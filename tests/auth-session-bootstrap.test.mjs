import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('protected routes wait for the real persisted-session check before redirecting',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  const store=readFileSync(new URL('../src/stores/authStore.ts',import.meta.url),'utf8')
  assert.match(app,/useEffect\([\s\S]*checkAuth\(\)/)
  assert.ok((app.match(/if\s*\(!isInitialized\)/g)||[]).length>=2,'both protected and login routes must wait for bootstrap')
  assert.match(store,/isInitialized:\s*!isTauri/)
  assert.match(store,/isInitialized:\s*true/)
  assert.match(store,/authRequestVersion/)
})
