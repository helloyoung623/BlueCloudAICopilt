"use client";

import { Toaster as Sonner } from "sonner";
import type { ToasterProps } from "sonner";
import "./sonner.css";
import { ToastIcon } from "./toast-icon";

const Toaster = ({ className, icons, toastOptions, ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="light"
      position="top-center"
      // 兜底：即使有人绕过 app/toast 直接调 sonner，页面上也最多只显示一条提示。
      visibleToasts={1}
      className={["toaster", className].filter(Boolean).join(" ")}
      icons={{
        success: <ToastIcon src="/assets/3486a.svg" alt="" />,
        error: <ToastIcon src="/assets/c60ad.svg" alt="" />,
        warning: <ToastIcon src="/assets/ad55b.svg" alt="" />,
        info: <ToastIcon src="/assets/c6dca.svg" alt="" />,
        loading: <ToastIcon className="toast-loading-icon" src="/assets/afd96.svg" alt="" />,
        close: <ToastIcon src="/assets/ec4ff.svg" alt="" />,
        ...icons,
      }}
      toastOptions={{ closeButtonAriaLabel: "关闭提示", ...toastOptions }}
      {...props}
    />
  );
};

export { Toaster };
