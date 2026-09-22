import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { getSignInFormHtml, getSignInFormScript, isSignInEmail, SignInFormController } from "../src/ui/signInForm.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

test("inline email validation rejects malformed and untrusted webview values", async () => {
  const sent: string[] = [];
  const form = new SignInFormController(async email => { sent.push(email); }, () => {});
  for (const value of [undefined, null, {}, 4, "", " ", "bad", "a@b", "a@@b.com", "a b@c.com",
    'a@b.com\r\nBcc:other@example.com', '<x>@b.com', '"a"@b.com', "a".repeat(250) + "@b.com"]) {
    assert.equal(isSignInEmail(value), false);
    await form.submit(value);
    assert.equal(form.state.error, "Enter a valid email address.");
  }
  assert.deepEqual(sent, []);
  await form.submit("  Writer+beta@example.com  ");
  assert.deepEqual(sent, ["Writer+beta@example.com"]);
  assert.equal(form.state.sentEmail, "Writer+beta@example.com");
});

test("the host guards double submission and retains the entered address on retry", async () => {
  let finish!: () => void;
  const sent: string[] = [], changes: unknown[] = [];
  const form = new SignInFormController(async email => {
    sent.push(email); await new Promise<void>(resolve => { finish = resolve; });
  }, () => { changes.push(form.state); });
  const first = form.submit("writer@example.com");
  await form.submit("other@example.com");
  assert.deepEqual(sent, ["writer@example.com"]);
  assert.equal(form.state.busy, true);
  form.edit("changed-while-sending@example.com");
  assert.equal(form.state.email, "writer@example.com");
  assert.equal(form.state.sentEmail, undefined);
  finish(); await first;
  assert.equal(form.state.busy, false);
  assert.equal(form.state.sentEmail, "writer@example.com");
  assert.equal(changes.length, 2);
  const copy = form.state; copy.email = "changed@example.com";
  assert.equal(form.state.email, "writer@example.com");
});

test("unfinished email typing survives refresh without sending or rerendering", () => {
  const form = new SignInFormController(async () => { assert.fail("must not send"); }, () => { assert.fail("must not rerender"); });
  form.edit("writer@");
  form.edit({email:"bad"}); form.edit("x".repeat(255));
  assert.equal(form.state.email, "writer@");
  assert.match(getSignInFormHtml("start-sign-in", form.state), /value="writer@"/);
});

test("failures are inline, sanitized and retryable without claiming a sent email", async () => {
  let fail = true;
  const form = new SignInFormController(async () => { if (fail) throw Error("private-transport-secret"); }, () => {});
  await form.submit("writer@example.com");
  assert.equal(form.state.email, "writer@example.com");
  assert.equal(form.state.sentEmail, undefined);
  assert.equal(form.state.busy, false);
  assert.match(form.state.error!, /couldn’t confirm/);
  assert.doesNotMatch(form.state.error!, /private-transport-secret/);
  fail = false; await form.submit("writer@example.com");
  assert.equal(form.state.error, undefined);
  assert.equal(form.state.sentEmail, "writer@example.com");
  const he = new SignInFormController(async () => { throw Error("Wait one minute before requesting another sign-in email."); }, () => {}, () => "he");
  await he.submit("writer@example.com");
  assert.match(he.state.error!, /בעוד דקה/);
});

test("sign-out invalidates a pending result so an old address cannot return", async () => {
  let finish!: () => void;
  const form = new SignInFormController(() => new Promise<void>(resolve => { finish = resolve; }), () => {});
  const pending = form.submit("old@example.com");
  form.reset(); finish(); await pending;
  assert.deepEqual(form.state, {});
});

test("welcome and panel put a labelled email form beside the primary action", () => {
  for (const html of [getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out" }),
    getEditorLmPanelHtml({ initialized: false, accountState: "signed-out" })]) {
    assert.match(html, /<label for="sign-in-email">Email address/);
    assert.match(html, /type="email".*autocomplete="email"/);
    assert.match(html, /type="submit"[^>]*>Send sign-in link/);
    assert.match(html, /form-action 'none'/);
    assert.match(html, /aria-live="polite"/);
    assert.doesNotMatch(html, /<button[^>]+data-command="(?:editorlm-sign-in|start-sign-in)"/);
  }
  const html = getSignInFormHtml("editorlm-sign-in", {email: '\"/><img src=x>', error: '<script>alert(1)</script>', busy:true}, "he");
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /dir="rtl"/);
  assert.match(html, /dir="ltr" required/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /type="submit" disabled/);
  for (const state of ["active", "invited", "suspended", "closing", "deleted", "unavailable"] as const) {
    assert.doesNotMatch(getWelcomeHtml({workspaceOpen:false,initialized:false,accountState:state}), /<form class="sign-in-form"/);
  }
  const retry = getWelcomeHtml({workspaceOpen:false,initialized:false,accountState:"signed-out",
    signInEmail:"sent@example.com",signInForm:{email:"retry@example.com",error:"Try again"}});
  assert.match(retry, /<details open><summary>Email hasn’t arrived/);
  assert.match(retry, /value="retry@example.com"/);
});

test("both sign-in surfaces reserve a feedback line before any message appears", () => {
  for (const interfaceLocale of ["en", "he"]) {
    for (const html of [getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out", interfaceLocale }),
      getEditorLmPanelHtml({ initialized: false, accountState: "signed-out", interfaceLocale })]) {
      assert.match(html, /class="sign-in-feedback"><\/p>/);
      assert.match(html, /\.sign-in-feedback\s*\{[^}]*line-height:1\.5;[^}]*min-height:1\.5em;[^}]*margin:8px 0;/);
      assert.doesNotMatch(html, /\.sign-in-feedback:empty\s*\{[^}]*(?:display:none|height:0)/);
    }
  }
});

test("sent-email screens offer static webmail links without forwarding the registration email", () => {
  for (const interfaceLocale of ["en", "he"]) {
    for (const signInEmail of [undefined, "writer@example.com"]) {
      const state = { initialized: false, accountState: "signed-out" as const, interfaceLocale, signInEmail };
      for (const html of [getWelcomeHtml({ ...state, workspaceOpen: false }), getEditorLmPanelHtml(state)]) {
        const links = [...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]);
        assert.deepEqual(links, signInEmail ? ["https://mail.google.com/", "https://outlook.office.com/mail/"] : []);
        assert.doesNotMatch(html, /type="password"/);
        if (signInEmail) assert.match(html, interfaceLocale === "he" ? /אותו מחשב/ : /same computer/);
      }
    }
  }
});

test("form submission handles Enter, validation and immediate duplicate prevention without navigation", () => {
  let submit!: (event: {preventDefault(): void}) => void, focused = false, prevented = 0;
  let input!: () => void;
  const messages: unknown[] = [];
  const email = {value:"invalid",disabled:false,checkValidity:()=>true,focus:()=>{focused=true;},setAttribute:()=>{},removeAttribute:()=>{},
    addEventListener:(name:string,handler:()=>void)=>{assert.equal(name,"input");input=handler;}};
  const button = {disabled:false,textContent:"Send sign-in link"};
  const feedback = {textContent:"",classList:{add:()=>{},remove:()=>{}}};
  const form = {dataset:{signInCommand:"editorlm-sign-in"},setAttribute:()=>{},
    querySelector:(selector:string)=>selector.startsWith("input")?email:selector.startsWith("button")?button:feedback,
    addEventListener:(name:string,handler:typeof submit)=>{assert.equal(name,"submit");submit=handler;}};
  runInNewContext(getSignInFormScript(), {document:{querySelectorAll:()=>[form]},vscode:{postMessage:(message:unknown)=>{messages.push(JSON.parse(JSON.stringify(message)));}}});
  const event = {preventDefault:()=>{prevented++;}};
  submit(event);
  assert.equal(focused,true); assert.equal(messages.length,0); assert.match(feedback.textContent,/valid email/);
  email.value="writer@"; input();
  assert.deepEqual(messages.shift(), {command:"sign-in-email-changed", email:"writer@"});
  assert.equal(feedback.textContent, "");
  email.value="  writer@example.com  "; submit(event); submit(event);
  assert.equal(prevented,3); assert.equal(button.disabled,true); assert.equal(email.disabled,true);
  input(); assert.equal(button.textContent,"Sending…");
  assert.deepEqual(messages,[{command:"editorlm-sign-in",email:"writer@example.com"}]);
});

test("both host message paths consume the form email without a VS Code input popup", async () => {
  const source=await readFile("src/extension.ts","utf8");
  assert.doesNotMatch(source,/showInputBox/);
  assert.match(source,/provider.startSignIn\(message.email\)/);
  assert.match(source,/this.startSignIn\(message.email\)/);
  assert.match(source,/!await hasUsageConsent\(\) \|\| await this.accountService.state\(\) !== "signed-out"/);
});
