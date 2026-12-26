import axios, { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { ENV } from "@/constants";

export const apiClient = axios.create({
  baseURL: ENV.API_URL,
  timeout: 10000,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

const AUTH_NO_REFRESH_PATHS = [
  "/api/auth/refresh",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/google",
  "/api/auth/guest",
  "/api/auth/logout",
  "/api/v1/auth/refresh",
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/google",
  "/api/v1/auth/guest",
  "/api/v1/auth/logout",
];

let refreshInFlight: Promise<string | null> | null = null;

function clearAllStoredTokens(): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem("nimble_guest_token");
    localStorage.removeItem("token");
    localStorage.removeItem("nimble_auth_token");
  } catch {}
}

function getActiveToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return (
      sessionStorage.getItem("nimble_guest_token") ||
      localStorage.getItem("token") ||
      localStorage.getItem("nimble_auth_token")
    );
  } catch {
    return null;
  }
}

async function refreshAccessToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const res = await axios.post(
        `${ENV.API_URL}/api/auth/refresh`,
        {},
        { withCredentials: true, timeout: 10000 }
      );
      const data = res.data?.data ?? res.data;
      const newToken = typeof data?.token === "string" ? data.token : null;
      if (!newToken) {
        clearAllStoredTokens();
        return null;
      }
      const isGuest = Boolean(data?.user?.isGuest ?? data?.user?.is_guest);
      if (isGuest) {
        sessionStorage.setItem("nimble_guest_token", newToken);
        localStorage.removeItem("token");
        localStorage.removeItem("nimble_auth_token");
      } else {
        sessionStorage.removeItem("nimble_guest_token");
        sessionStorage.removeItem("nimble_voice_guest");
        localStorage.setItem("token", newToken);
        localStorage.setItem("nimble_auth_token", newToken);
      }
      return newToken;
    } catch {
      clearAllStoredTokens();
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

// Request interceptor: attach active access token
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getActiveToken();
    if (token && config.headers) {
      config.headers.Authorization = token.startsWith("Bearer ")
        ? token
        : `Bearer ${token}`;
    }
    return config;
  },
  (error: AxiosError) => Promise.reject(error)
);

// Response interceptor: unwrap Go backend `{ status, message, data }` and refresh short-lived JWTs once on 401
apiClient.interceptors.response.use(
  (response: AxiosResponse) => {
    if (response.data && response.data.data !== undefined) {
      return response.data.data;
    }
    return response.data;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const url = originalRequest?.url || "";
    const shouldSkipRefresh = AUTH_NO_REFRESH_PATHS.some((path) => url.includes(path));

    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !shouldSkipRefresh &&
      typeof window !== "undefined"
    ) {
      originalRequest._retry = true;
      const newToken = await refreshAccessToken();
      if (newToken) {
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
        }
        return apiClient(originalRequest);
      }
    }

    if (error.response?.status === 401) {
      clearAllStoredTokens();
    }
    return Promise.reject(error);
  }
);
