import React from 'react'
import ReactDOM from 'react-dom/client'
import App from "./app/App"
import { cloudConversationAccount } from "./app/chat/cloud-conversations"
import { CloudHistoryGate } from "./app/chat/cloud-history-gate"
import { loggedIn } from "./app/login-session"
import LoginPage from "./app/login-page"
import { LocaleProvider } from "./app/i18n"
import { DemoModePage, DemoModeProvider } from "./app/demo-mode"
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
  return !loggedIn() || /^\/login\/?$/.test(pathname) || hash.startsWith('#/login')
}

const root = ReactDOM.createRoot(document.getElementById('root')!)

function AppPage() {
  return (
    <DemoModePage>
      {isLoginRoute() ? <><LoginPage /><Toaster position="top-center" /></> : <CloudHistoryGate><App /></CloudHistoryGate>}
    </DemoModePage>
  )
}

// 冷启动 logo 动画：本次会话首次进入时播放一次，结束后进入正常页面。
// 已认证 Google 页面由云端数据门控负责展示同一启动标志，在云端门控内完整播放一次，不重复播放冷启动动画。
let splashDone = hasSplashPlayed() || (!isLoginRoute() && Boolean(cloudConversationAccount()))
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
