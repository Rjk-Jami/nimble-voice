import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractFunctionBody(source, signatureMarker) {
  const start = source.indexOf(signatureMarker);
  assert.notEqual(start, -1, `Could not find ${signatureMarker}`);
  return source.slice(start);
}

test("room-lifecycle: createRoom awaits POST /api/v1/rooms and socket room.join ack before committing room state", () => {
  const useRoomsSrc = readRel("hooks/useRooms.ts");
  const createSection = extractFunctionBody(useRoomsSrc, "const createRoom = async");
  const joinSectionStart = createSection.indexOf("const joinRoom = async");
  const createBody = createSection.slice(0, joinSectionStart === -1 ? createSection.length : joinSectionStart);

  // Must not synthesize client-side room IDs
  assert.doesNotMatch(createBody, /room-\$\{Date\.now\(\)\}/);
  assert.doesNotMatch(createBody, /room_\$\{Date\.now\(\)\}/);

  // Strict ordering: auth -> REST POST -> applyRoomCreated -> socketService.joinRoom -> setCurrentRoom -> joinRoomInStore
  const authIdx = createBody.indexOf("await ensureAuthToken()");
  const postIdx = createBody.indexOf("await apiClient.post(API_PATHS.ROOMS.CREATE");
  const upsertIdx = createBody.indexOf("applyRoomCreated(");
  const socketJoinIdx = createBody.indexOf("await socketService.joinRoom(");
  const setCurrentIdx = createBody.indexOf("setCurrentRoom(");
  const storeJoinIdx = createBody.indexOf("joinRoomInStore(");

  assert.ok(authIdx !== -1, "createRoom must call ensureAuthToken()");
  assert.ok(postIdx > authIdx, "REST POST must run after ensureAuthToken()");
  assert.ok(upsertIdx > postIdx, "applyRoomCreated must run after REST POST");
  assert.ok(socketJoinIdx > upsertIdx, "socketService.joinRoom must run after applyRoomCreated");
  assert.ok(setCurrentIdx > socketJoinIdx, "setCurrentRoom must run after socketService.joinRoom ack");
  assert.ok(storeJoinIdx > socketJoinIdx, "joinRoomInStore must run after socketService.joinRoom ack");
});

test("room-lifecycle: createRoom surfaces error on failure and never fabricates fallback rooms", () => {
  const useRoomsSrc = readRel("hooks/useRooms.ts");
  const createSection = extractFunctionBody(useRoomsSrc, "const createRoom = async");
  const joinSectionStart = createSection.indexOf("const joinRoom = async");
  const createBody = createSection.slice(0, joinSectionStart === -1 ? createSection.length : joinSectionStart);

  // Must toast and rethrow on auth failure, REST failure, missing id, and socket join failure
  assert.match(createBody, /toast\.error\(err\.message\);\s*throw err;/);
  assert.match(createBody, /toast\.error\(message\);\s*throw err;/);
  assert.match(createBody, /if \(!rawRoom\?\.id\)/);
  assert.match(createBody, /toast\.error\(message\);\s*throw new Error\(message\);/);

  // CreateRoomModal must not supply fallback host and must keep modal open on failure
  const modalSrc = readRel("components/CreateRoomModal.tsx");
  assert.doesNotMatch(modalSrc, /Alex Miller/);
  assert.doesNotMatch(modalSrc, /p-host-1/);
  assert.match(modalSrc, /await createRoom\(validation\.data\)/);
  assert.match(modalSrc, /try\s*\{\s*await createRoom\(validation\.data\);\s*closeCreateModal\(\);\s*reset\([\s\S]*?\);\s*\}\s*catch/);
});

test("room-lifecycle: joinRoom has no optimistic joinRoomInStore and evicts HTTP 404 rooms without local-mesh bypass", () => {
  const useRoomsSrc = readRel("hooks/useRooms.ts");
  const joinBody = extractFunctionBody(useRoomsSrc, "const joinRoom = async");

  // No local audio mesh mode bypass
  assert.doesNotMatch(joinBody, /local audio mesh mode/i);

  // REST join must occur before socket join, which must occur before joinRoomInStore
  const restJoinIdx = joinBody.indexOf("await apiClient.post(API_PATHS.ROOMS.JOIN(");
  const socketJoinIdx = joinBody.indexOf("await socketService.joinRoom(");
  const storeJoinIdx = joinBody.indexOf("joinRoomInStore(");

  assert.ok(restJoinIdx !== -1, "joinRoom must call REST POST /rooms/:id/join");
  assert.ok(socketJoinIdx > restJoinIdx, "socketService.joinRoom must follow REST join");
  assert.ok(storeJoinIdx > socketJoinIdx, "joinRoomInStore must not run optimistically before REST and socket ack");

  // HTTP 404 must immediately tombstone/evict via applyRoomDeleted and return false
  assert.match(joinBody, /status === 404[\s\S]*?applyRoomDeleted\(room\.id\)[\s\S]*?return false;/);
});

test("room-lifecycle: joinRoom handles HTTP 409 (full) and 423 (locked) rejections with toast feedback", () => {
  const useRoomsSrc = readRel("hooks/useRooms.ts");
  const joinBody = extractFunctionBody(useRoomsSrc, "const joinRoom = async");

  assert.match(joinBody, /status === 423[\s\S]*?toast\.error\([^)]*locked/i);
  assert.match(joinBody, /status === 409[\s\S]*?toast\.error\([^)]*full/i);
  // Both paths fall through to `return false;` inside the catch block
  const catchStart = joinBody.indexOf("} catch (err: any) {");
  const catchEnd = joinBody.indexOf("let ack;", catchStart);
  const catchBlock = joinBody.slice(catchStart, catchEnd);
  assert.match(catchBlock, /return false;/);
  assert.doesNotMatch(catchBlock, /joinRoomInStore\(/);
  assert.doesNotMatch(catchBlock, /setCurrentRoom\(/);
});

test("room-lifecycle: normalizeParticipant keys strictly by userId / user_id / user.id over join-row raw.id", () => {
  const normalizeSrc = readRel("lib/normalize.ts");
  const fnStart = normalizeSrc.indexOf("export function normalizeParticipant");
  const fnEnd = normalizeSrc.indexOf("export function normalizeRoom");
  const fnBody = normalizeSrc.slice(fnStart, fnEnd);

  const userIdIdx = fnBody.indexOf("raw.userId");
  const userIdSnakeIdx = fnBody.indexOf("raw.user_id");
  const nestedUserIdIdx = fnBody.indexOf("userObj?.userId");
  const nestedUserObjIdIdx = fnBody.indexOf("userObj?.id");
  const rawIdIdx = fnBody.indexOf("raw.id ??");

  assert.ok(userIdIdx !== -1, "normalizeParticipant must check raw.userId");
  assert.ok(userIdSnakeIdx > userIdIdx, "normalizeParticipant must check raw.user_id");
  assert.ok(nestedUserIdIdx > userIdSnakeIdx, "normalizeParticipant must check userObj?.userId");
  assert.ok(nestedUserObjIdIdx > nestedUserIdIdx, "normalizeParticipant must check userObj?.id");
  assert.ok(rawIdIdx > nestedUserObjIdIdx, "raw.id must only be a final fallback after user identity fields");

  // Must not synthesize fallback IDs
  assert.doesNotMatch(normalizeSrc, /usr_guest/);
  assert.doesNotMatch(normalizeSrc, /usr_host/);
  assert.doesNotMatch(normalizeSrc, /usr_\$\{Date\.now\(\)\}/);
  assert.doesNotMatch(normalizeSrc, /room_\$\{Date\.now\(\)\}/);
});

test("room-lifecycle: zero synthetic rooms, obsolete lib/store.ts deleted, and zero Alex Miller / usr_host / p-host-1 fallbacks", () => {
  // lib/store.ts must not exist
  assert.equal(
    fs.existsSync(path.join(rootDir, "lib/store.ts")),
    false,
    "obsolete lib/store.ts must be deleted"
  );

  // lib/data.ts must preserve TOPIC_PROMPTS and purge INITIAL_ROOMS
  const dataSrc = readRel("lib/data.ts");
  assert.doesNotMatch(dataSrc, /\bINITIAL_ROOMS\b/);
  assert.match(dataSrc, /export const TOPIC_PROMPTS\s*=/);

  // Scan lib/, stores/, hooks/, and components/ for forbidden synthetic artifacts
  const dirsToScan = ["lib", "stores", "hooks", "components"];
  const forbidden = /\bINITIAL_ROOMS\b|Alex Miller|\busr_host\b|\bp-host-1\b|lib\/store/;
  const offenders = [];

  for (const dir of dirsToScan) {
    for (const filePath of walkFiles(path.join(rootDir, dir))) {
      const content = fs.readFileSync(filePath, "utf8");
      if (forbidden.test(content)) {
        offenders.push(path.relative(rootDir, filePath));
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found forbidden synthetic artifacts in: ${offenders.join(", ")}`
  );
});
