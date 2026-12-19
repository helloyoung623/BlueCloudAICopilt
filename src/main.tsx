import React from 'react'
import ReactDOM from 'react-dom/client'
import App from "./app/App"
import LoginPage from "./app/login-page"
import { LocaleProvider } from "./app/i18n"
import { DemoModeBar, DemoModePage, DemoModeProvider, useDemoMode } from "./app/demo-mode"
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

const APPROVAL_PREVIEW_PARAM = "approval-preview"

const isApprovalPreviewRoute = () =>
  new URLSearchParams(window.location.search).get(APPROVAL_PREVIEW_PARAM) === "1"

function AppPage() {
  const { isDemoMode } = useDemoMode()
  const isLogin = isLoginRoute()
  const preview = !isLogin && isDemoMode && isApprovalPreviewRoute()
  const previewUrl = new URL(window.location.href)
  if (preview) previewUrl.searchParams.delete(APPROVAL_PREVIEW_PARAM)
  else previewUrl.searchParams.set(APPROVAL_PREVIEW_PARAM, "1")

  return (
    <DemoModePage>
      <DemoModeBar approvalDemoLink={isLogin ? undefined : { href: previewUrl.href, exit: preview }} />
      {isLogin ? <><LoginPage /><Toaster position="top-center" /></> : <App approvalPreview={preview} />}
    </DemoModePage>
  )
}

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
        {splashDone ? (
          <DemoModeProvider>
            <AppPage />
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
