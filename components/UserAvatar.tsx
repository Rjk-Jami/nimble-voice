"use client";

import React, { useState, useEffect } from "react";

interface UserAvatarProps {
  name?: string | null;
  src?: string | null;
  className?: string;
  alt?: string;
}

const AVATAR_PALETTE = [
  "#16a34a",
  "#0284c7",
  "#7c3aed",
  "#db2777",
  "#ea580c",
  "#0d9488",
  "#4f46e5",
  "#ca8a04",
];

function getInitials(name?: string | null): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    const chars = Array.from(parts[0]);
    return (chars[0] || "?").toLocaleUpperCase();
  }
  const first = Array.from(parts[0])[0] || "";
  const last = Array.from(parts[parts.length - 1])[0] || "";
  return `${first}${last}`.toLocaleUpperCase() || "?";
}

function getBackgroundColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

export function UserAvatar({
  name,
  src,
  className = "w-10 h-10 rounded-full",
  alt,
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const trimmedSrc = (src || "").trim();
  if (trimmedSrc && !imgFailed) {
    return (
      <img
        src={trimmedSrc}
        alt={alt || name || "User avatar"}
        className={`${className} object-cover`}
        onError={() => setImgFailed(true)}
      />
    );
  }

  const initials = getInitials(name);
  const bg = getBackgroundColor((name || "unknown").trim().toLowerCase());

  return (
    <div
      role="img"
      aria-label={alt || name || "User avatar"}
      className={`${className} flex items-center justify-center font-bold text-white select-none shrink-0`}
      style={{ backgroundColor: bg }}
    >
      {initials}
    </div>
  );
}
