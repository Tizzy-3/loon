const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const site = "https://www.xiaohaios.com";
const page = site + "/aspx3/mobile/qiandao.aspx";
const form = '<input name="__VIEWSTATE" value="a+b"><input name="__VIEWSTATEGENERATOR" value="G"><a id="_lbtqd"></a>';
const landing = '<!DOCTYPE html><html lang="zh-CN"><head><title>哈士奇</title></head><script>window.location.replace(urlWithRandom2)</script></html>';

function runtime(store) {
  return {
    $loon: {}, console: { log() {} },
    $persistentStore: {
      read: key => store[key],
      write: (value, key) => { store[key] = value; return true; },
    },
  };
}

function capture(url = page, status = 200) {
  const store = {};
  vm.runInNewContext(read("loon_cookie_capture.js"), {
    ...runtime(store), $request: { url, headers: { Cookie: "session=fake" } },
    $response: { status, headers: {} }, $done() {},
  });
  return store;
}

async function run(store, reply) {
  const calls = [];
  let report;
  const client = method => (options, callback) => {
    calls.push({ method, ...options });
    const { status = 200, headers = {}, body = "", error = null } = reply(options, method, calls.length);
    callback(error, { status, headers }, body);
  };
  await new Promise(resolve => vm.runInNewContext(read("loon_signin.js"), {
    ...runtime(store), $httpClient: { get: client("GET"), post: client("POST") },
    $notification: { post: (title, subtitle, body) => { report = body; } }, $done: resolve,
  }));
  return { calls, report };
}

test("plugin matches only the new sign-in page for Hashiqi and refreshes both scripts", () => {
  const plugin = read("DailySignIn.plugin");
  assert.doesNotMatch(plugin, /haxiaohaios2/);
  assert.match(plugin, /hostname = www\.xiaohaios\.com,/);
  assert.match(plugin, /loon_signin\.js\?v=\d+/);
  const rule = plugin.split("\n").find(line => line.includes("哈士奇 Cookie"));
  const pattern = new RegExp(rule.split(" ")[1]);
  assert.ok(pattern.test(page + "?t=1"));
  assert.ok(!pattern.test(site + "/aspx3/mobile/login.aspx"));
  assert.match(rule, /loon_cookie_capture\.js\?v=3/);
  assert.match(rule, /enable=\{capture_enable\}/);
});

test("old credentials are not forwarded, and a login redirect is not captured", async () => {
  assert.deepEqual(capture(page, 302), {});
  assert.deepEqual(capture(site + "/aspx3/mobile/login.aspx"), {});
  const result = await run({ QX_SIGNIN_HASHIQI_COOKIE: "old=fake", QX_SIGNIN_HASHIQI_USERNAME: "old", QX_SIGNIN_HASHIQI_PASSWORD: "fake" }, () => ({}));
  assert.equal(result.calls.length, 0);
  assert.match(result.report, /www\.xiaohaios\.com/);
});

test("new session signs once and verifies the reward", async () => {
  let signed = false;
  const { calls, report } = await run(capture(), (options, method) => {
    if (options.url.endsWith("/Honor.ashx")) return { body: JSON.stringify({ signedToday: signed, addjifen: 20 }) };
    if (options.url.includes("usercenter.aspx")) return { body: '<div class="balance-amount">1,234</div>' };
    if (method === "POST") signed = true;
    return { body: form };
  });
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.url.startsWith(site + "/") && call.headers.Cookie === "session=fake"));
  assert.equal(calls[0].url, page);
  assert.equal(calls[2].url, page);
  assert.match(calls[2].body, /__VIEWSTATE=a%2Bb.*__EVENTTARGET=_lbtqd/);
  assert.match(report, /状态：成功\n获得狗粮：\+20\n狗粮总数：1,234/);
});

test("already signed skips the postback", async () => {
  const { calls, report } = await run(capture(), o => ({ body: o.url.endsWith("Honor.ashx") ? '{"signedToday":"True"}' : form }));
  assert.equal(calls.filter(c => c.url === page && c.method === "POST").length, 0);
  assert.match(report, /状态：成功/);
});

test("login redirect explains how to refresh the session", async () => {
  const { calls, report } = await run(capture(), o => o.url === page
    ? { status: 302, headers: { Location: "/aspx3/mobile/login.aspx?t=qiandao" } }
    : { body: '<form id="loginForm"><input name="txtUser_sign_in">登录</form>' });
  assert.equal(calls.length, 2);
  assert.match(report, /重新登录/);
});

test("redirect to a different host is stopped before a request or postback", async () => {
  const { calls, report } = await run(capture(), () => ({ status: 302, headers: { Location: "https://vip.ioshashiqi.com/" } }));
  assert.equal(calls.length, 1);
  assert.match(report, /域名/);
});

test("landing page never triggers a blind POST or appears in the notification", async () => {
  const { calls, report } = await run(capture(), () => ({ body: landing }));
  assert.equal(calls.length, 1);
  assert.match(report, /签到页/);
  assert.doesNotMatch(report, /DOCTYPE|VIEWSTATE/);
});

test("a timed out sign-in is not submitted again", async () => {
  const { calls, report } = await run(capture(), (o, method) => {
    if (o.url.endsWith("/Honor.ashx")) return { body: '{"signedToday":false}' };
    return method === "POST" ? { error: "timeout" } : { body: form };
  });
  assert.equal(calls.filter(c => c.url === page && c.method === "POST").length, 1);
  assert.match(report, /状态：失败/);
});

test("a reward preview and an existing balance cannot override an unsigned status", async () => {
  const { report } = await run(capture(), o => {
    if (o.url.endsWith("/Honor.ashx")) return { body: '{"signedToday":false}' };
    if (o.url.includes("usercenter.aspx")) return { body: '<div class="balance-amount">1,234</div>' };
    return { body: form + '<span id="today-reward">+10 狗粮</span>' };
  });
  assert.match(report, /状态：失败\n获得狗粮：未知/);
});

test("a landing page on the status endpoint stops sign-in without leaking HTML", async () => {
  const { calls, report } = await run(capture(), o => ({ body: o.url === page ? form : landing }));
  assert.equal(calls.length, 2);
  assert.match(report, /状态：失败/);
  assert.doesNotMatch(report, /DOCTYPE/);
});

test("capture handles an HTTP status line", () => {
  assert.equal(capture(page, "HTTP/1.1 200 OK").QX_SIGNIN_HASHIQI_XIAOHAIOS_COOKIE, "session=fake");
});

test("a failed balance lookup cannot undo a confirmed sign-in", async () => {
  const store = capture();
  store.QX_SIGNIN_REQUEST_RETRIES = "0";
  const { report } = await run(store, o => {
    if (o.url === page) return { body: form };
    if (o.url.endsWith("/Honor.ashx")) return { body: '{"signedToday":"True","addjifen":20}' };
    return { status: 503, body: landing };
  });
  assert.match(report, /状态：成功\n获得狗粮：\+20\n狗粮总数：未知/);
});

const centerUrl = site + "/aspx3/mobile/usercenter.aspx?action=index";
const center = '<title>会员中心</title><a href="qiandao.aspx">签到</a><span class="balance-amount">240狗粮</span>';
const login = '<form id="loginForm"><input name="txtUser_sign_in">登录</form>';

test("empty page recovers through member center, refreshes session and submits only once", async () => {
  let gets = 0, posts = 0;
  const { calls, report } = await run(capture(), (o, method) => {
    if (o.url === centerUrl) return { body: center, headers: { "Set-Cookie": "session=renewed; Path=/" } };
    if (o.url.endsWith("/Honor.ashx")) return { body: JSON.stringify({ signedToday: !!posts, addjifen: 10 }) };
    if (method === "POST") { posts++; return { body: "OK" }; }
    return { body: ++gets === 1 ? "" : form };
  });
  assert.equal(gets, 2);
  assert.equal(posts, 1);
  assert.equal(calls[1].url, centerUrl);
  assert.equal(calls[2].headers.Cookie, "session=renewed");
  assert.equal(calls[2].headers.Referer, centerUrl);
  assert.match(calls[2].headers["Cache-Control"], /no-cache/);
  assert.match(report, /状态：成功/);
});

test("a script jump to the home login entry can restore a remembered session", async () => {
  let gets = 0;
  const { calls, report } = await run(capture(), o => {
    if (o.url === page) return { body: ++gets === 1 ? '<script>location.href="/aspx3/mobile/login.aspx?action=index"</script>' : form };
    if (o.url.endsWith("/Honor.ashx")) return { body: '{"signedToday":"True","addjifen":25}' };
    return { body: center };
  });
  assert.equal(gets, 2);
  assert.ok(calls.every(c => c.url.startsWith(site + "/")));
  assert.equal(calls.filter(c => c.url === page && c.method === "POST").length, 0);
  assert.match(report, /状态：成功\n获得狗粮：\+25/);
});

test("unrecognized page followed by a login form asks for a new session", async () => {
  const { calls, report } = await run(capture(), o => ({ body: o.url === page ? "<script>location.replace('login.aspx')</script>" : login }));
  assert.match(report, /重新登录/);
  assert.ok(calls.every(c => c.method === "GET"));
  assert.doesNotMatch(report, /检查网站域名|请更新每日签到插件/);
});

test("a persistent unknown response is diagnosed without leaking page contents", async () => {
  const { calls, report } = await run(capture(), () => ({ body: "<title>secret=private</title>unknown" }));
  assert.match(report, /HTTP 200/);
  assert.doesNotMatch(report, /secret|private|检查网站域名/);
  assert.ok(calls.length <= 3 && calls.every(c => c.method === "GET"));
});

test("a verification screen requires manual intervention", async () => {
  const { calls, report } = await run(capture(), () => ({ body: "<title>安全验证</title>请完成人机验证" }));
  assert.equal(calls.length, 1);
  assert.match(report, /Safari.*验证/);
});

test("a 302 HTTP status line with an empty body is followed as a redirect", async () => {
  const { calls, report } = await run(capture(), o => o.url === page
    ? { status: "HTTP/1.1 302 Found", headers: { location: "/aspx3/mobile/login.aspx" } }
    : { body: login });
  assert.equal(calls[1]?.url, site + "/aspx3/mobile/login.aspx");
  assert.match(report, /重新登录/);
});

test("a server-renewed session survives the next run only after a confirmed sign-in", async () => {
  const store = capture();
  const key = "QX_SIGNIN_HASHIQI_XIAOHAIOS_COOKIE";
  const runOnce = signed => run(store, o => {
    if (o.url === page) return { body: form, headers: { "Set-Cookie": "session=renewed; Path=/" } };
    if (o.url.endsWith("Honor.ashx")) return { body: JSON.stringify({ signedToday: signed }) };
    return { body: center };
  });
  await runOnce(false);
  assert.equal(store[key], "session=fake");
  await runOnce(true);
  assert.equal(store[key], "session=renewed");
  const { calls } = await runOnce(true);
  assert.equal(calls[0].headers.Cookie, "session=renewed");
});

test("a fresh manual login takes precedence over an older scheduled run", async () => {
  const store = capture();
  const key = "QX_SIGNIN_HASHIQI_XIAOHAIOS_COOKIE";
  await run(store, o => {
    if (o.url === page) return { body: form, headers: { "Set-Cookie": "session=renewed; Path=/" } };
    store[key] = "session=manual";
    return { body: o.url.endsWith("Honor.ashx") ? '{"signedToday":true}' : center };
  });
  assert.equal(store[key], "session=manual");
});
