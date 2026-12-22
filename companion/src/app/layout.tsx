import "./globals.css";
export const metadata = {
  title: "CE-ADE Companion",
  appleWebApp: { capable: true, title: "CE-ADE", statusBarStyle: "default" },
  manifest: "/manifest.webmanifest",
  icons: { apple: "/icons/apple.png" },
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5f7" },
    { media: "(prefers-color-scheme: dark)", color: "#101217" },
  ],
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{__html:`try{const t=localStorage.getItem("appearance");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}`}}/></head>
      <body>{children}</body>
    </html>
  );
}
