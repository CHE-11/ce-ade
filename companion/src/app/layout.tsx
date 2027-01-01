import "./globals.css";
import { ConfirmProvider } from "../components/ConfirmDialog";
export const metadata = {
  title: "CE-ADE Companion",
  referrer: "no-referrer" as const,
  appleWebApp: { capable: true, title: "CE-ADE", statusBarStyle: "default" },
  manifest: "/manifest.webmanifest",
  icons: { apple: "/icons/apple.png" },
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5f7" },
    { media: "(prefers-color-scheme: dark)", color: "#101217" },
  ],
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-build={process.env.COMPANION_BUILD_ID} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{__html:`try{if(window.top!==window.self){document.documentElement.hidden=true;document.documentElement.style.display="none"}}catch{document.documentElement.hidden=true;document.documentElement.style.display="none"}try{if(location.hash.startsWith("#v5=")){window.__companionLaunchHref=location.href;history.replaceState(null,"",location.pathname+location.search)}}catch{}try{const t=localStorage.getItem("appearance");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}`}}/>
        {/* Mobile Safari can ignore the viewport zoom limit. */}
        <script dangerouslySetInnerHTML={{__html:`
          if (navigator.maxTouchPoints > 1) {
            document.addEventListener("gesturestart", event => event.preventDefault(), { passive: false });
          }
        `}}/>
      </head>
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
