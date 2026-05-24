import { createHmac, randomBytes, timingSafeEqual, pbkdf2Sync } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const FREE_LIMIT = Number(process.env.FREE_LIMIT || 3);
const DATA_DIR = join(__dirname, "data");
const DB_PATH = join(DATA_DIR, "db.json");
const SESSION_COOKIE = "poststock_session";
const STRIPE_API_BASE = "https://api.stripe.com/v1";
const RESEND_API_BASE = "https://api.resend.com";
const SENDGRID_API_BASE = "https://api.sendgrid.com/v3";
const DEFAULT_APP_URL = "https://poststocken.com";
let dbQueue = Promise.resolve();

const templates = [
  {
    network: "X",
    make: (theme) =>
      `「${theme}」で成果が出ない人ほど、いきなり正解を探しがち。\n\nまず見るべきは、今やっていることの中で「続いていること」と「止まっていること」。\n\n改善は、気合いよりも観察から始まる。`,
  },
  {
    network: "Threads",
    make: (theme) =>
      `${theme}について相談されると、最初に聞くのは「何を増やしたいですか？」ではなく「何を減らしたいですか？」です。\n\n手間、不安、迷い、後回し。\n\nここが減るだけで、ちゃんと前に進める人は多いです。`,
  },
  {
    network: "X",
    make: (theme) =>
      `${theme}でよくある失敗。\n\n・最初から完璧を狙う\n・他人のやり方をそのまま真似る\n・続ける仕組みを作らない\n\n小さく試して、反応を見て、少しずつ直す。この順番が一番強い。`,
  },
  {
    network: "Threads",
    make: (theme) =>
      `最近あらためて思うのは、${theme}に必要なのは「すごいノウハウ」より「毎週ちゃんと振り返れる余白」だということ。\n\n忙しい時ほど、考える時間を予定に入れるだけで結果が変わる。`,
  },
  {
    network: "X",
    make: (theme) =>
      `${theme}を始めるなら、まずこの3つだけでいい。\n\n1. 今の困りごとを書き出す\n2. すぐ試せる行動を1つ決める\n3. 1週間後に数字か感覚で見直す\n\n大きく変える前に、小さく確かめる。`,
  },
  {
    network: "Threads",
    make: (theme) =>
      `${theme}で「ちゃんとやっているのに伸びない」と感じる時は、努力不足ではなく見せ方不足のことがあります。\n\n誰に、何が、どう良くなるのか。\n\nここを言葉にするだけで伝わり方が変わります。`,
  },
  {
    network: "X",
    make: (theme) =>
      `${theme}について、あなたが今いちばん面倒だと感じている作業は何ですか？\n\n面倒なところには、改善のヒントがある。\n\n商品づくりも発信も、だいたい不満の近くから始まる。`,
  },
  {
    network: "Threads",
    make: (theme) =>
      `お客様に${theme}を説明するとき、専門用語を増やすより「日常のどの場面で楽になるか」を伝えた方が届きやすいです。\n\n人は機能より、自分の生活が変わるイメージに反応します。`,
  },
  {
    network: "X",
    make: (theme) =>
      `${theme}で迷ったら、判断基準はシンプル。\n\n「今日の自分が続けられるか」\n「未来のお客様が理解できるか」\n「1週間後に検証できるか」\n\nこの3つを満たす施策は強い。`,
  },
  {
    network: "Threads",
    make: (theme) =>
      `${theme}の投稿ネタに困ったら、過去の自分に向けて書くのがおすすめです。\n\n悩んでいたこと、勘違いしていたこと、知って楽になったこと。\n\nそれは今まさに誰かが欲しい言葉かもしれません。`,
  },
];

function now() {
  return new Date().toISOString();
}

async function loadDb() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    return normalizeDb(JSON.parse(await readFile(DB_PATH, "utf8")));
  } catch {
    return normalizeDb({ users: [], sessions: [] });
  }
}

function normalizeDb(db) {
  db.users ||= [];
  db.sessions ||= [];
  db.posts ||= [];
  db.notificationPrefs ||= {};
  db.notificationLog ||= {};
  return db;
}

async function saveDb(db) {
  await writeFile(DB_PATH, JSON.stringify(db, null, 2));
}

async function withDb(mutator) {
  const operation = dbQueue.then(async () => {
    const db = await loadDb();
    const result = await mutator(db);
    await saveDb(db);
    return result;
  });
  dbQueue = operation.catch(() => {});
  return operation;
}

function json(res, status, payload, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(payload));
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

function sessionCookie(token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  return JSON.parse(raw.toString("utf8"));
}

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const hash = pbkdf2Sync(password, salt, 210000, 32, "sha256").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, expected] = stored.split(":");
  const actual = hashPassword(password, salt).split(":")[1];
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    plan: user.plan,
    freeUsed: user.freeUsed,
    freeLimit: FREE_LIMIT,
    freeRemaining: user.plan === "paid" ? null : Math.max(FREE_LIMIT - user.freeUsed, 0),
  };
}

function publicPost(post) {
  return {
    id: post.id,
    theme: post.theme,
    network: post.network,
    text: post.text,
    status: post.status,
    favorite: Boolean(post.favorite),
    scheduledDate: post.scheduledDate || "",
    postedDate: post.postedDate || "",
    reactionMemo: post.reactionMemo || "",
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
  };
}

async function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const db = await loadDb();
  const session = db.sessions.find((item) => item.token === token);
  if (!session) return null;
  return db.users.find((user) => user.id === session.userId) || null;
}

function generatePosts(theme) {
  return templates.map((template) => ({
    theme,
    network: template.network,
    text: template.make(theme),
  }));
}

function defaultNotificationPrefs() {
  return {
    weeklyPrep: true,
    unusedDraft: true,
    monthlyReview: true,
    sevenDayInactive: true,
  };
}

function userPosts(db, userId) {
  return db.posts
    .filter((post) => post.userId === userId)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

function dashboardFor(db, user) {
  const posts = userPosts(db, user.id);
  const currentMonth = new Date().toISOString().slice(0, 7);
  const stats = {
    generatedThisMonth: user.generatedThisMonth?.[currentMonth] || 0,
    saved: posts.length,
    drafts: posts.filter((post) => post.status === "draft").length,
    scheduled: posts.filter((post) => post.status === "scheduled").length,
    posted: posts.filter((post) => post.status === "posted").length,
    favorites: posts.filter((post) => post.favorite).length,
  };

  return {
    stats,
    posts: posts.map(publicPost),
    suggestions: suggestionsFor(posts),
    notificationPrefs: {
      ...defaultNotificationPrefs(),
      ...(db.notificationPrefs[user.id] || {}),
    },
  };
}

function suggestionsFor(posts) {
  const recentThemes = [...new Set(posts.map((post) => post.theme).filter(Boolean))].slice(0, 3);
  const baseThemes = recentThemes.length ? recentThemes : ["あなたのサービス", "お客様のよくある悩み", "今月の告知"];
  const angles = ["お客様の声", "よくある誤解", "失敗談", "Before/After", "今週の学び", "購入前の不安"];
  const suggestions = [];

  for (const theme of baseThemes) {
    for (const angle of angles) {
      suggestions.push(`${theme} × ${angle}`);
      if (suggestions.length === 6) return suggestions;
    }
  }

  return suggestions;
}

function requireUser(user) {
  if (!user) {
    const error = new Error("ログインしてください。");
    error.status = 401;
    throw error;
  }
}

function daysBetween(fromIso, to = new Date()) {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return 0;
  return Math.floor((to.getTime() - from.getTime()) / 86400000);
}

function dateKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function weekKey(date = new Date()) {
  const oneJan = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const dayNumber = Math.floor((date - oneJan) / 86400000) + 1;
  const week = Math.ceil((dayNumber + oneJan.getUTCDay()) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function monthKey(date = new Date()) {
  return date.toISOString().slice(0, 7);
}

function lastDayOfMonth(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
}

function appBaseUrl() {
  return process.env.APP_URL || DEFAULT_APP_URL;
}

function cronAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production";
  return req.headers.authorization === `Bearer ${secret}`;
}

function emailProvider() {
  return (process.env.EMAIL_PROVIDER || "console").toLowerCase();
}

function emailFrom() {
  return process.env.EMAIL_FROM || "PostStock <no-reply@example.com>";
}

async function sendEmail(message) {
  const provider = emailProvider();
  if (provider === "resend") return sendResendEmail(message);
  if (provider === "sendgrid") return sendSendGridEmail(message);
  if (provider === "ses") return sendSesEmail(message);

  console.log("[notification email]", JSON.stringify(message, null, 2));
  return { provider: "console", id: `console_${Date.now()}` };
}

async function sendResendEmail({ to, subject, text }) {
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY を設定してください。");
  const response = await fetch(`${RESEND_API_BASE}/emails`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: emailFrom(),
      to: [to],
      subject,
      text,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Resendでメールを送信できませんでした。");
  return { provider: "resend", id: data.id };
}

async function sendSendGridEmail({ to, subject, text }) {
  if (!process.env.SENDGRID_API_KEY) throw new Error("SENDGRID_API_KEY を設定してください。");
  const response = await fetch(`${SENDGRID_API_BASE}/mail/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: parseEmailFrom(emailFrom()),
      subject,
      content: [{ type: "text/plain", value: text }],
    }),
  });
  if (!response.ok) {
    const textBody = await response.text();
    throw new Error(textBody || "SendGridでメールを送信できませんでした。");
  }
  return { provider: "sendgrid", id: response.headers.get("x-message-id") || `sendgrid_${Date.now()}` };
}

async function sendSesEmail(message) {
  if (!process.env.AWS_SES_ENDPOINT_URL) {
    throw new Error("SESを使う場合はAWS_SES_ENDPOINT_URLを設定するか、SendGrid/Resendを利用してください。");
  }
  const response = await fetch(process.env.AWS_SES_ENDPOINT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: emailFrom(), ...message }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "SESエンドポイントでメールを送信できませんでした。");
  return { provider: "ses", id: data.id };
}

function parseEmailFrom(value) {
  const match = value.match(/^(.*)<(.+)>$/);
  if (!match) return { email: value };
  return { name: match[1].trim(), email: match[2].trim() };
}

function mailText({ title, body, action = "PostStockを開く" }) {
  return `${title}

${body}

${action}: ${appBaseUrl()}

通知設定はPostStockの「通知設定」から変更できます。`;
}

function notificationCandidates(db, date = new Date()) {
  const candidates = [];
  const today = dateKey(date);
  const currentWeek = weekKey(date);
  const currentMonth = monthKey(date);
  const isMonday = date.getUTCDay() === 1;
  const isMonthEndWindow = date.getUTCDate() >= Math.max(28, lastDayOfMonth(date) - 2);

  for (const user of db.users) {
    const prefs = { ...defaultNotificationPrefs(), ...(db.notificationPrefs[user.id] || {}) };
    const log = db.notificationLog[user.id] || {};
    const posts = userPosts(db, user.id);
    const drafts = posts.filter((post) => post.status === "draft");
    const lastActivity = user.updatedAt || user.createdAt;

    if (prefs.weeklyPrep && isMonday && log.weeklyPrep !== currentWeek) {
      candidates.push({
        user,
        key: "weeklyPrep",
        logValue: currentWeek,
        subject: "今週の投稿案を準備しましょう",
        text: mailText({
          title: "今週の投稿案を準備しましょう",
          body: "月曜のうちに投稿案を数本作っておくと、発信が止まりにくくなります。PostStockで今週分の下書きを作りましょう。",
        }),
      });
    }

    if (prefs.unusedDraft) {
      for (const draft of drafts) {
        const key = `unusedDraft:${draft.id}`;
        if (daysBetween(draft.createdAt, date) >= 3 && log[key] !== today) {
          candidates.push({
            user,
            key,
            logValue: today,
            subject: "保存済みの下書きがあります",
            text: mailText({
              title: "保存済みの下書きがあります",
              body: `「${draft.theme || "保存済み投稿"}」の下書きが残っています。投稿済みにするか、反応メモを残して次の改善につなげましょう。`,
            }),
          });
          break;
        }
      }
    }

    if (prefs.monthlyReview && isMonthEndWindow && log.monthlyReview !== currentMonth) {
      const posted = posts.filter((post) => post.status === "posted" && post.postedDate?.startsWith(currentMonth));
      candidates.push({
        user,
        key: "monthlyReview",
        logValue: currentMonth,
        subject: "今月の投稿をふりかえりましょう",
        text: mailText({
          title: "今月の投稿をふりかえりましょう",
          body: `今月の投稿済みは${posted.length}件です。反応がよかった投稿にメモを残すと、来月の投稿提案が使いやすくなります。`,
        }),
      });
    }

    if (prefs.sevenDayInactive && daysBetween(lastActivity, date) >= 7 && log.sevenDayInactive !== today) {
      const suggestion = suggestionsFor(posts)[0] || "あなたのサービス × お客様の声";
      candidates.push({
        user,
        key: "sevenDayInactive",
        logValue: today,
        subject: "次の投稿ネタを用意しました",
        text: mailText({
          title: "次の投稿ネタを用意しました",
          body: `しばらく投稿作成が止まっています。次は「${suggestion}」で投稿案を作るのがおすすめです。`,
        }),
      });
    }
  }

  return candidates;
}

async function runNotificationWorker({ dryRun = false } = {}) {
  const db = await loadDb();
  const candidates = notificationCandidates(db);
  const sent = [];
  const errors = [];

  for (const candidate of candidates) {
    try {
      let result = { provider: "dry-run", id: `dry_${Date.now()}` };
      if (!dryRun) {
        result = await sendEmail({
          to: candidate.user.email,
          subject: candidate.subject,
          text: candidate.text,
        });
      }

      sent.push({
        to: candidate.user.email,
        key: candidate.key,
        provider: result.provider,
        id: result.id,
      });

      if (!dryRun) {
        await withDb((latestDb) => {
          latestDb.notificationLog[candidate.user.id] ||= {};
          latestDb.notificationLog[candidate.user.id][candidate.key] = candidate.logValue;
        });
      }
    } catch (error) {
      errors.push({
        to: candidate.user.email,
        key: candidate.key,
        error: error.message,
      });
    }
  }

  return {
    dryRun,
    checked: candidates.length,
    sent,
    errors,
  };
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function ensurePassword(password) {
  if (String(password || "").length < 8) {
    throw new Error("パスワードは8文字以上で入力してください。");
  }
}

function siteUrl(req) {
  return process.env.APP_URL || DEFAULT_APP_URL || `http://${req.headers.host}`;
}

async function createStripeCheckout(req, user) {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_PRICE_ID;
  if (!secretKey || !priceId) {
    throw new Error("STRIPE_SECRET_KEY と STRIPE_PRICE_ID を設定してください。");
  }

  const baseUrl = siteUrl(req);
  const params = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    customer_email: user.email,
    client_reference_id: user.id,
    success_url: `${baseUrl}/?checkout=success`,
    cancel_url: `${baseUrl}/?checkout=cancel`,
    "metadata[userId]": user.id,
    "subscription_data[metadata][userId]": user.id,
  });

  const response = await fetch(`${STRIPE_API_BASE}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Stripe Checkoutを作成できませんでした。");
  return data.url;
}

function verifyStripeSignature(rawBody, signatureHeader) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET を設定してください。");
  if (!signatureHeader) throw new Error("Stripe署名ヘッダーがありません。");

  const parts = Object.fromEntries(signatureHeader.split(",").map((item) => item.split("=", 2)));
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!timestamp || !signature) throw new Error("Stripe署名ヘッダーが不正です。");

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("Stripe署名を検証できませんでした。");
  }
}

async function handleStripeEvent(event) {
  await withDb((db) => {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const userId = session.client_reference_id || session.metadata?.userId;
      const user = db.users.find((item) => item.id === userId);
      if (user) {
        user.plan = "paid";
        user.stripeCustomerId = session.customer || user.stripeCustomerId;
        user.stripeSubscriptionId = session.subscription || user.stripeSubscriptionId;
        user.updatedAt = now();
      }
    }

    if (
      event.type === "customer.subscription.deleted" ||
      event.type === "customer.subscription.paused" ||
      event.type === "invoice.payment_failed"
    ) {
      const object = event.data.object;
      const subscriptionId = object.subscription || object.id;
      const userId = object.metadata?.userId;
      const user = db.users.find(
        (item) => item.id === userId || (subscriptionId && item.stripeSubscriptionId === subscriptionId),
      );
      if (user) {
        user.plan = "free";
        user.updatedAt = now();
      }
    }
  });
}

async function serveIndex(res) {
  const html = await readFile(join(__dirname, "index.html"), "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(html);
}

async function handleApi(req, res, pathname) {
  try {
    if (pathname === "/api/register" && req.method === "POST") {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      ensurePassword(body.password);
      if (!email.includes("@")) throw new Error("メールアドレスを入力してください。");

      const { token, user } = await withDb((db) => {
        if (db.users.some((item) => item.email === email)) {
          throw new Error("このメールアドレスは登録済みです。");
        }
        const newUser = {
          id: randomBytes(12).toString("hex"),
          email,
          passwordHash: hashPassword(body.password),
          plan: "free",
          freeUsed: 0,
          generatedThisMonth: {},
          createdAt: now(),
          updatedAt: now(),
        };
        const session = { token: randomBytes(32).toString("hex"), userId: newUser.id, createdAt: now() };
        db.users.push(newUser);
        db.sessions.push(session);
        return { token: session.token, user: newUser };
      });
      return json(res, 201, { user: publicUser(user) }, { "Set-Cookie": sessionCookie(token) });
    }

    if (pathname === "/api/login" && req.method === "POST") {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const { token, user } = await withDb((db) => {
        const found = db.users.find((item) => item.email === email);
        if (!found || !verifyPassword(body.password || "", found.passwordHash)) {
          throw new Error("メールアドレスまたはパスワードが違います。");
        }
        const session = { token: randomBytes(32).toString("hex"), userId: found.id, createdAt: now() };
        db.sessions.push(session);
        found.updatedAt = now();
        return { token: session.token, user: found };
      });
      return json(res, 200, { user: publicUser(user) }, { "Set-Cookie": sessionCookie(token) });
    }

    if (pathname === "/api/logout" && req.method === "POST") {
      const token = parseCookies(req)[SESSION_COOKIE];
      await withDb((db) => {
        db.sessions = db.sessions.filter((session) => session.token !== token);
      });
      return json(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    }

    if (pathname === "/api/me" && req.method === "GET") {
      const user = await currentUser(req);
      return json(res, 200, { user: user ? publicUser(user) : null });
    }

    if (pathname === "/api/dashboard" && req.method === "GET") {
      const user = await currentUser(req);
      requireUser(user);
      const db = await loadDb();
      return json(res, 200, dashboardFor(db, user));
    }

    if (pathname === "/api/generate" && req.method === "POST") {
      const user = await currentUser(req);
      requireUser(user);
      const body = await readJson(req);
      const theme = String(body.theme || "").trim().replace(/\s+/g, " ");
      if (!theme) throw new Error("テーマを入力してください。");

      const updated = await withDb((db) => {
        const found = db.users.find((item) => item.id === user.id);
        if (!found) throw new Error("ユーザーが見つかりません。");
        if (found.plan !== "paid" && found.freeUsed >= FREE_LIMIT) {
          const error = new Error("無料体験の3回分を使い切りました。有料プランに切り替えてください。");
          error.status = 402;
          throw error;
        }
        if (found.plan !== "paid") found.freeUsed += 1;
        const currentMonth = new Date().toISOString().slice(0, 7);
        found.generatedThisMonth ||= {};
        found.generatedThisMonth[currentMonth] = (found.generatedThisMonth[currentMonth] || 0) + 1;
        found.updatedAt = now();
        return found;
      });

      return json(res, 200, { posts: generatePosts(theme), user: publicUser(updated) });
    }

    if (pathname === "/api/posts" && req.method === "GET") {
      const user = await currentUser(req);
      requireUser(user);
      const db = await loadDb();
      return json(res, 200, { posts: userPosts(db, user.id).map(publicPost) });
    }

    if (pathname === "/api/posts" && req.method === "POST") {
      const user = await currentUser(req);
      requireUser(user);
      const body = await readJson(req);
      const text = String(body.text || "").trim();
      if (!text) throw new Error("保存する投稿文がありません。");

      const post = await withDb((db) => {
        const found = db.users.find((item) => item.id === user.id);
        if (found) found.updatedAt = now();
        const saved = {
          id: randomBytes(12).toString("hex"),
          userId: user.id,
          theme: String(body.theme || "").trim(),
          network: body.network === "Threads" ? "Threads" : "X",
          text,
          status: "draft",
          favorite: false,
          scheduledDate: "",
          postedDate: "",
          reactionMemo: "",
          createdAt: now(),
          updatedAt: now(),
        };
        db.posts.push(saved);
        return saved;
      });

      return json(res, 201, { post: publicPost(post) });
    }

    const postMatch = pathname.match(/^\/api\/posts\/([a-f0-9]+)$/);
    if (postMatch && req.method === "PATCH") {
      const user = await currentUser(req);
      requireUser(user);
      const body = await readJson(req);
      const updated = await withDb((db) => {
        const post = db.posts.find((item) => item.id === postMatch[1] && item.userId === user.id);
        if (!post) {
          const error = new Error("投稿が見つかりません。");
          error.status = 404;
          throw error;
        }

        if (["draft", "scheduled", "posted", "archived"].includes(body.status)) {
          post.status = body.status;
          if (body.status === "posted" && !post.postedDate) post.postedDate = new Date().toISOString().slice(0, 10);
        }
        if (typeof body.favorite === "boolean") post.favorite = body.favorite;
        if (typeof body.scheduledDate === "string") post.scheduledDate = body.scheduledDate;
        if (typeof body.postedDate === "string") post.postedDate = body.postedDate;
        if (typeof body.reactionMemo === "string") post.reactionMemo = body.reactionMemo.slice(0, 500);
        post.updatedAt = now();
        const found = db.users.find((item) => item.id === user.id);
        if (found) found.updatedAt = now();
        return post;
      });
      return json(res, 200, { post: publicPost(updated) });
    }

    if (pathname === "/api/notifications" && req.method === "PATCH") {
      const user = await currentUser(req);
      requireUser(user);
      const body = await readJson(req);
      const prefs = await withDb((db) => {
        const current = {
          ...defaultNotificationPrefs(),
          ...(db.notificationPrefs[user.id] || {}),
        };
        for (const key of Object.keys(defaultNotificationPrefs())) {
          if (typeof body[key] === "boolean") current[key] = body[key];
        }
        db.notificationPrefs[user.id] = current;
        const found = db.users.find((item) => item.id === user.id);
        if (found) found.updatedAt = now();
        return current;
      });
      return json(res, 200, { notificationPrefs: prefs });
    }

    if (pathname === "/api/checkout" && req.method === "POST") {
      const user = await currentUser(req);
      requireUser(user);
      const url = await createStripeCheckout(req, user);
      return json(res, 200, { url });
    }

    if (pathname === "/api/stripe/webhook" && req.method === "POST") {
      const raw = await readBody(req);
      verifyStripeSignature(raw.toString("utf8"), req.headers["stripe-signature"]);
      const event = JSON.parse(raw.toString("utf8"));
      await handleStripeEvent(event);
      return json(res, 200, { received: true });
    }

    if (pathname === "/api/cron/notifications" && req.method === "POST") {
      if (!cronAuthorized(req)) return json(res, 401, { error: "cron secretが違います。" });
      const body = await readJson(req);
      const result = await runNotificationWorker({ dryRun: Boolean(body.dryRun) });
      return json(res, 200, result);
    }

    return json(res, 404, { error: "Not found" });
  } catch (error) {
    return json(res, error.status || 400, { error: error.message || "Bad request" });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith("/api/")) {
    await handleApi(req, res, url.pathname);
    return;
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    await serveIndex(res);
    return;
  }

  redirect(res, "/");
});

server.listen(PORT, () => {
  console.log(`PostStock running on http://localhost:${PORT}`);
  startNotificationInterval();
});

function startNotificationInterval() {
  if (process.env.ENABLE_NOTIFICATION_WORKER !== "true") return;
  const intervalMinutes = Number(process.env.WORKER_INTERVAL_MINUTES || 60);
  const intervalMs = Math.max(intervalMinutes, 5) * 60 * 1000;
  console.log(`Notification worker enabled. Interval: ${Math.round(intervalMs / 60000)} minutes`);
  setInterval(() => {
    runNotificationWorker()
      .then((result) => {
        if (result.sent.length || result.errors.length) {
          console.log("[notification worker]", JSON.stringify(result));
        }
      })
      .catch((error) => console.error("[notification worker error]", error));
  }, intervalMs);
}
