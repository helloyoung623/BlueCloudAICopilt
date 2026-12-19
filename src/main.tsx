import React from 'react'
import ReactDOM from 'react-dom/client'
import App from "./app/App"
import LoginPage from "./app/login-page"
import { LocaleProvider } from "./app/i18n"
import { DemoModeBar, DemoModePage, DemoModeProvider } from "./app/demo-mode"
import { Toaster } from "./app/components/ui/sonner"
import { applyOsMarker } from "./app/platform/os"
import LogoSplash, { hasSplashPlayed, markSplashPlayed } from "./app/components/logo-splash"
import './styles/index.css'

// 必须在 React 渲染前给 html 打平台标记，避免字体字重首屏闪烁
applyOsMarker()

// 登录页单独成页：/login（`/#/login` 也可，方便静态预览）
const isLoginRoute = () => {
  const { pathname, hash } = window.location
  if (pathname === '/login.html') return true
  if (pathname === '/login.html') return true
  return /^\/login\/?$/.test(pathname) || hash.startsWith('#/login')
}

const root = ReactDOM.createRoot(document.getElementById('root')!)

const isApprovalPreviewRoute = () =>
  import.meta.env.DEV &&
  new URLSearchParams(window.location.search).get("approval-preview") === "1"
// 冷启动 logo 动画：本次会话首次进入时播放一次，结束后进入正常页面。
let splashDone = hasSplashPlayed() || isApprovalPreviewRoute()
const onSplashDone = () => {
  markSplashPlayed()
  splashDone = true
  render()
}

const render = () => {
  root.render(
    <React.StrictMode>
      <LocaleProvider>
        {isApprovalPreviewRoute() ? (
          <DemoModeProvider>
            <DemoModePage>
              <DemoModeBar />
              <App approvalPreview />
            </DemoModePage>
          </DemoModeProvider>
        ) : splashDone ? (
          <DemoModeProvider>
            <DemoModePage>
              <DemoModeBar />
              {isLoginRoute() ? <><LoginPage /><Toaster position="top-center" /></> : <App />}
            </DemoModePage>
          </DemoModeProvider>
        ) : (
          <LogoSplash onDone={onSplashDone} />
        )}
      </LocaleProvider>
    </React.StrictMode>,
  )
}

render()

// 仅 hash 变化时浏览器不会重新加载，手动切一次页面
window.addEventListener('hashchange', render)
