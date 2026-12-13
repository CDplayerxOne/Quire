import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { Instrument_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import Header from "@/components/Header";
import ReactQueryProvider from "@/components/providers/ReactQueryProvider";

const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const hasValidClerkKey = Boolean(
  publishableKey && !publishableKey.includes("your_clerk"),
);

// Variable fonts: Instrument Sans with its width axis for condensed headings.
const instrumentSans = Instrument_Sans({
  variable: "--font-instrument-sans",
  subsets: ["latin"],
  axes: ["wdth"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Quire",
  description: "Interactive documents built from your sources.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const shell = (
    <html
      lang="en"
      className={`${instrumentSans.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-ground font-sans text-body">
        <ReactQueryProvider>
          {/* Header is a client component that hides itself on /workspace routes */}
          <Header />
          {children}
        </ReactQueryProvider>
      </body>
    </html>
  );

  if (!hasValidClerkKey) {
    return shell;
  }

  return (
    <ClerkProvider publishableKey={publishableKey!} afterSignOutUrl="/">
      {shell}
    </ClerkProvider>
  );
}
