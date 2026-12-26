"use client";

import React from "react";
import { SWRConfig } from "swr";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { swrGlobalConfig } from "@/lib/swr-config";
import { Toaster } from "sonner";

interface ProvidersProps {
  children: React.ReactNode;
}

const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";

export function Providers({ children }: ProvidersProps) {
  const content = (
    <SWRConfig value={swrGlobalConfig}>
      {children}
      <Toaster
        theme="dark"
        position="top-right"
        richColors
        closeButton
        toastOptions={{
          style: {
            background: "#161c23",
            border: "1px solid #2a3340",
            color: "#dde3ed",
          },
        }}
      />
    </SWRConfig>
  );

  if (!GOOGLE_CLIENT_ID) {
    return content;
  }

  return (
    <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
      {content}
    </GoogleOAuthProvider>
  );
}
