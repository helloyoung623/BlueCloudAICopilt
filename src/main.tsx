import React from 'react'
import ReactDOM from 'react-dom/client'
import { cloudConversationAccount } from "./app/chat/cloud-conversations"
import { loggedIn } from "./app/login-session"
import LoginPage from "./app/login-page"
import { LocaleProvider } from "./app/i18n"
import { DemoModePage, DemoModeProvider } from "./app/demo-mode"
import { Toaster } from "./app/components/ui/sonner"
import { applyOsMarker } from "./app/platform/os"
import { createEntryRoute } from "./app/platform/entry-route"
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

type EntryPage = { login: true } | { login: false; Application: React.ComponentType }

function AppPage({ page }: { page: EntryPage }) {
  return (
    <DemoModePage>
      {page.login ? <><LoginPage /><Toaster position="top-center" /></> : <page.Application />}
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

const renderPage = (page: EntryPage) => {
  root.render(
    <React.StrictMode>
      <LocaleProvider>
        {splashDone ? (
          <DemoModeProvider>
            <AppPage page={page} />
          </DemoModeProvider>
        ) : (
          <LogoSplash onDone={onSplashDone} />
        )}
      </LocaleProvider>
    </React.StrictMode>,
  )
}

// For a protected route, retain the original start-up order after the
// application's module graph has loaded. No added loading UI, and the public
// route renders immediately without downloading that graph at all.
const render = createEntryRoute<React.ComponentType>({
  isLogin: isLoginRoute,
  loadApp: () => import("./app/authenticated-app").then(module => module.default),
  renderLogin: () => renderPage({ login: true }),
  renderApp: Application => renderPage({ login: false, Application }),
  onLoadError: error => console.error("应用加载失败，请刷新重试。", error),
})

render()

// 仅 hash 变化时浏览器不会重新加载，手动切一次页面
window.addEventListener('hashchange', render)
