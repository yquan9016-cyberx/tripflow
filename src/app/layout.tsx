import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const geistSans = localFont({
  src: "./fonts/GeistVF.woff",
  variable: "--font-geist-sans",
  weight: "100 900",
});
const geistMono = localFont({
  src: "./fonts/GeistMonoVF.woff",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: "TripFlow · 智能旅行行程规划助手",
  description:
    "基于固定锚点与可调整节点的多日旅行行程调度，自动生成低折返、符合时间约束的可执行行程。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // 浏览器扩展（深色模式等）会在水合前给 <html> 注入属性（如 data-theme），
    // 这里显式忽略，避免误报淹没真实的水合错误。
    <html lang="zh-CN" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
        >
          <div
            className="absolute -left-40 -top-48 h-[450px] w-[650px] rounded-full blur-3xl"
            style={{
              background:
                "radial-gradient(circle, rgba(167,139,250,0.16) 0%, rgba(196,181,253,0.07) 45%, transparent 75%)",
            }}
          />
          <div
            className="absolute -right-40 top-[38%] h-[500px] w-[500px] rounded-full blur-3xl"
            style={{
              background:
                "radial-gradient(circle, rgba(192,132,252,0.08) 0%, transparent 70%)",
            }}
          />
        </div>
        {children}
      </body>
    </html>
  );
}
