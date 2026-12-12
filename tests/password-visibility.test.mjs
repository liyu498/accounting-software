import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");

test("login and first-run setup expose password visibility controls", () => {
  const loginPage = read("src/pages/LoginPage.tsx");

  assert.match(loginPage, /EyeOff/);
  assert.match(loginPage, /type=\{showPassword \? "text" : "password"\}/);
  assert.match(loginPage, /type=\{showPasswordConfirm \? "text" : "password"\}/);
  assert.match(loginPage, /aria-label=\{showPassword \? "隐藏密码" : "显示密码"\}/);
  assert.match(
    loginPage,
    /aria-label=\{showPasswordConfirm \? "隐藏确认密码" : "显示确认密码"\}/,
  );
});

test("member password creation and reset expose password visibility controls", () => {
  const roleManager = read("src/pages/settings/RoleManager.tsx");

  assert.match(roleManager, /aria-label=\{showPassword \? '隐藏初始密码' : '显示初始密码'\}/);
  assert.match(
    roleManager,
    /aria-label=\{showPasswordConfirm \? '隐藏确认密码' : '显示确认密码'\}/,
  );
  assert.match(roleManager, /aria-label=\{showPassword \? '隐藏新密码' : '显示新密码'\}/);
});
