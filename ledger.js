// =========================================================
// ledger.js
// Đọc tin nhắn chuyển khoản theo mẫu trong nhóm nhân viên
// và ghi tự động vào Google Sheets (mở bằng Excel được).
//
// Mẫu tin nhắn:
//   Tên: 3043
//   Sonu Dhaliya Patialavi
//   Tiền: 47kw
//   Tk: dung
//   Ngày và Giờ ck: 12/12 lúc 14h9p
//
// Cài đặt:
//   npm install
//   Tạo Apps Script Web App theo hướng dẫn trong apps-script/Code.gs
//
// Biến môi trường (.env hoặc Render):
//   LEDGER_CHAT_ID              ID nhóm nhân viên (nhiều nhóm: cách nhau dấu phẩy)
//   GOOGLE_SHEET_ID             Chỉ dùng làm thông tin tham khảo; phần ghi do Apps Script xử lý
//   GOOGLE_APPS_SCRIPT_URL      URL Web App của Apps Script (bắt buộc để ghi sheet)
//   LEDGER_TAB                  Tên sheet để ghi (mặc định "Chi")
//   ERROR_TAB                   Sheet phụ lưu tin không đọc được (tuỳ chọn, vd "Loi")
//   LEDGER_ADMIN_IDS            ID admin nhận báo lỗi khi ghi thất bại (cách nhau dấu phẩy)
// =========================================================

require("dotenv").config();

// =========================================================
// CẤU HÌNH
// =========================================================

const LEDGER_CHAT_IDS = String(process.env.LEDGER_CHAT_ID || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID || "";
const APPS_SCRIPT_URL = String(process.env.GOOGLE_APPS_SCRIPT_URL || "").trim();
const LEDGER_TAB = process.env.LEDGER_TAB || "Chi";
const ERROR_TAB = process.env.ERROR_TAB || "";
const ADMIN_IDS = String(process.env.LEDGER_ADMIN_IDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const TZ = "Asia/Ho_Chi_Minh";

// Quy ước đơn vị tiền. Muốn đổi thì sửa ở đây.
// Ví dụ: "47kw" = 47 * 1000 = 47.000đ
const MONEY_UNITS = {
  "": 1,
  d: 1,
  k: 1000,
  kw: 1000,
  nghin: 1000,
  w: 10000, // vạn
  tr: 1000000,
  trieu: 1000000,
  m: 1000000,
};

// Cột trong sheet. Hàng 1 của sheet nên dán đúng các tiêu đề này.
const HEADER = [
  "Thời điểm nhận",
  "STT",
  "Họ tên",
  "Số tiền",
  "Tài khoản",
  "Ngày giờ CK",
  "Ngày giờ CK (gốc)",
  "Nội dung gốc",
  "Người gửi",
  "Chat ID",
  "Message ID",
];

// =========================================================
// TIỆN ÍCH
// =========================================================

const pad = (n) => String(n).padStart(2, "0");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stripDiacritics(str = "") {
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

// Bỏ dấu + lowercase, dùng để NHẬN DIỆN nhãn (không dùng để lấy giá trị)
function foldLabel(str = "") {
  return stripDiacritics(str).toLowerCase().replace(/\s+/g, " ").trim();
}

// Chuẩn hoá: dấu hai chấm fullwidth, khoảng trắng không ngắt, khoảng trắng thừa
function normalize(text = "") {
  return String(text)
    .replace(/\uFF1A/g, ":")
    .replace(/\u00A0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n");
}

// "1.234.567" -> 1234567 | "47,5" -> 47.5 | "47.000" -> 47000
function parseAmount(numStr) {
  let s = String(numStr || "").replace(/\s/g, "");
  if (!s) return null;
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    s =
      lastComma > lastDot
        ? s.replace(/\./g, "").replace(",", ".")
        : s.replace(/,/g, "");
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const parts = s.split(sep);
    const last = parts[parts.length - 1];
    // Nhiều dấu, hoặc đuôi đúng 3 chữ số -> coi là dấu phân cách nghìn
    s = parts.length > 2 || last.length === 3 ? parts.join("") : parts.join(".");
  }

  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function parseMoney(rawValue) {
  const m = String(rawValue || "").match(/([\d][\d.,]*)\s*([^\d\s]*)/);
  if (!m) return null;

  const amount = parseAmount(m[1]);
  if (amount === null) return null;

  const unit = stripDiacritics(m[2] || "").toLowerCase();
  const mult = MONEY_UNITS[unit];
  if (mult === undefined) return null;

  return amount * mult;
}

// "12/12 lúc 14h9p" -> { iso: "2026-12-12 14:09", raw }
// Chấp nhận: 12/12, 12-12-2026, 14h9p, 14:09, 2h chiều, 14h
function parseDateTime(rawValue, now = new Date()) {
  const s = stripDiacritics(normalize(rawValue)).toLowerCase();

  const dm = s.match(/(\d{1,2})\s*[/\-.]\s*(\d{1,2})(?:\s*[/\-.]\s*(\d{2,4}))?/);
  if (!dm) return null;

  const day = parseInt(dm[1], 10);
  const month = parseInt(dm[2], 10);
  let year = dm[3] ? parseInt(dm[3], 10) : null;
  if (year !== null && year < 100) year += 2000;

  const tm = s.match(/(\d{1,2})\s*(?:h|:|gio)\s*(\d{1,2})?/);
  let hour = 0;
  let minute = 0;
  if (tm) {
    hour = parseInt(tm[1], 10);
    minute = tm[2] ? parseInt(tm[2], 10) : 0;
    if (/(chieu|toi|pm)/.test(s) && hour < 12) hour += 12;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59) return null;

  // Không có năm: chọn năm sao cho ngày đó không ở tương lai
  if (year === null) {
    year = now.getFullYear();
    const candidate = Date.UTC(year, month - 1, day, hour, minute);
    if (candidate > now.getTime() + 24 * 60 * 60 * 1000) year -= 1;
  }

  // Chặn ngày không tồn tại (31/02)
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }

  return {
    iso: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`,
    raw: String(rawValue || "").trim(),
  };
}

function formatNowVN(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (t) => (parts.find((p) => p.type === t) || {}).value || "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

// =========================================================
// PARSE TIN NHẮN
// =========================================================

// Nhận diện nhãn ở đầu dòng: "Tên:", "Tiền:", "Tk:", "Ngày và Giờ ck:", ...
// Trả về "ten" | "tien" | "tk" | "ngay" | null
function detectLabel(line) {
  const label = foldLabel(line.split(":")[0]);
  if (!label) return null;
  if (label === "ten") return "ten";
  if (label === "tien") return "tien";
  if (label === "tk" || label === "stk" || label.startsWith("tai khoan"))
    return "tk";
  if (label === "so tk" || label === "so tai khoan") return "tk";
  if (label.startsWith("ngay")) return "ngay";
  return null;
}

// Lấy phần sau dấu ":" đầu tiên của dòng
function valueOf(line) {
  const i = line.indexOf(":");
  return i >= 0 ? line.slice(i + 1).trim() : "";
}

/**
 * Đọc nội dung tin nhắn theo mẫu.
 * @returns {{ok: boolean, data: object, missing: string[]}}
 */
function parsePayment(text) {
  const src = normalize(text || "");
  const lines = src
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const missing = [];
  const data = {
    maNV: "",
    hoTen: "",
    money: null,
    tk: "",
    dateTime: null,
    raw: String(text || "").trim(),
  };

  const nameLines = [];
  let current = null;

  for (const line of lines) {
    const label = detectLabel(line);

    if (label) {
      current = label;
      const value = valueOf(line);

      if (label === "ten") data.maNV = value;
      else if (label === "tk") data.tk = value;
      else if (label === "tien") {
        data.money = parseMoney(value);
        if (data.money === null) missing.push("Tiền (không đọc được số tiền)");
      } else if (label === "ngay") {
        data.dateTime = parseDateTime(value);
        if (!data.dateTime) {
          missing.push("Ngày và Giờ ck (không đọc được ngày giờ)");
        }
      }
      continue;
    }

    // Dòng không có nhãn: chỉ là họ tên khi nằm ngay sau "Tên:"
    if (current === "ten") nameLines.push(line);
  }

  if (!data.maNV) missing.push("Tên");
  if (!data.tk) missing.push("Tk");
  if (!data.dateTime && !missing.includes("Ngày và Giờ ck (không đọc được ngày giờ)")) {
    missing.push("Ngày và Giờ ck");
  }
  if (data.money === null && !missing.includes("Tiền (không đọc được số tiền)")) {
    missing.push("Tiền");
  }

  data.hoTen = nameLines.join(" ").trim();

  return { ok: missing.length === 0, data, missing };
}

// =========================================================
// GOOGLE SHEETS (qua Apps Script Web App)
// =========================================================

async function withRetry(fn, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      console.error(`⚠️ Ghi sheet lỗi (lần ${i}/${attempts}):`, e.message);
      if (i < attempts) await sleep(500 * i * i);
    }
  }
  throw lastErr;
}

async function appendToTab(tab, row) {
  return withRetry(async () => {
    if (!APPS_SCRIPT_URL) {
      throw new Error(
        "Thiếu GOOGLE_APPS_SCRIPT_URL trong biến môi trường.",
      );
    }

    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "append",
        tab,
        row,
        spreadsheetId: GOOGLE_SHEET_ID,
      }),
    });

    const text = await res.text();
    let result;
    try {
      result = JSON.parse(text);
    } catch (_) {
      throw new Error(
        `Apps Script trả về không phải JSON: ${text.slice(0, 300)}`,
      );
    }

    if (!res.ok || result.ok !== true) {
      throw new Error(result.error || `Apps Script HTTP ${res.status}`);
    }

    return result;
  });
}

// Xếp hàng các lệnh ghi để tránh đọc/ghi chồng nhau khi nhiều người gửi cùng lúc
let writeQueue = Promise.resolve();
function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

function buildRow(data, ctx) {
  const msg = ctx.message;
  const sender = ctx.from || {};
  return [
    formatNowVN(),
    data.maNV,
    data.hoTen,
    data.money === null ? "" : data.money,
    data.tk,
    data.dateTime ? data.dateTime.iso : "",
    data.dateTime ? data.dateTime.raw : "",
    data.raw,
    sender.username ? `@${sender.username}` : String(sender.id || ""),
    String(msg.chat.id),
    String(msg.message_id),
  ];
}

// =========================================================
// CHỐNG GHI TRÙNG (Telegram có thể gửi lại update sau khi bot restart)
// =========================================================

const seenKeys = new Set();
const SEEN_MAX = 5000;

function isDuplicate(key) {
  if (seenKeys.has(key)) return true;
  seenKeys.add(key);
  if (seenKeys.size > SEEN_MAX) {
    const first = seenKeys.values().next().value;
    seenKeys.delete(first);
  }
  return false;
}

// =========================================================
// NHẮC NHÂN VIÊN KHI SAI MẪU (tối đa 1 lần / 10 giây / nhóm)
// =========================================================

const lastWarnAt = new Map();
const WARN_COOLDOWN_MS = 10 * 1000;

const SAMPLE_TEXT =
  "Tên: 3043\n" +
  "Sonu Dhaliya Patialavi\n" +
  "Tiền: 47kw\n" +
  "Tk: dung\n" +
  "Ngày và Giờ ck: 12/12 lúc 14h9p";

async function warnInvalid(ctx, missing) {
  const chatId = String(ctx.chat.id);
  const now = Date.now();
  if (now - (lastWarnAt.get(chatId) || 0) < WARN_COOLDOWN_MS) return;
  lastWarnAt.set(chatId, now);

  const text =
    "⚠️ Chưa đọc được mẫu tin nhắn.\n" +
    `Thiếu / sai: ${missing.join(", ")}\n\n` +
    "Mẫu đúng:\n" +
    SAMPLE_TEXT;

  try {
    await ctx.reply(text, { reply_to_message_id: ctx.message.message_id });
  } catch (e) {
    // Nhóm có thể đã tắt reply hoặc tin đã bị xoá
    try {
      await ctx.reply(text);
    } catch (_) {}
  }
}

async function notifyAdmins(ctx, errorText) {
  for (const adminId of ADMIN_IDS) {
    try {
      await ctx.telegram.sendMessage(
        adminId,
        `❌ Lỗi ghi bảng chuyển khoản:\n${errorText.slice(0, 1500)}`,
      );
    } catch (e) {
      console.error(`Không gửi được báo lỗi cho admin ${adminId}:`, e.message);
    }
  }
}

// =========================================================
// HÀM CHÍNH - gọi từ bot.js
// =========================================================

/**
 * Xử lý tin nhắn cho nhóm nhân viên.
 * @returns {Promise<boolean>} true nếu tin nhắn thuộc nhóm được theo dõi
 */
async function handleLedgerMessage(ctx) {
  try {
    const msg = ctx && ctx.message;
    if (!msg) return false;

    const chatId = String(ctx.chat.id);
    if (!LEDGER_CHAT_IDS.includes(chatId)) return false;

    // Bỏ qua tin do bot gửi / tin hệ thống / lệnh
    if (ctx.from && ctx.from.is_bot) return true;

    const raw = ctx.album
      ? (ctx.album[0] && ctx.album[0].caption) || ""
      : msg.text || msg.caption || "";

    if (!raw.trim()) return true;
    if (raw.trim().startsWith("/")) return true;

    // Chống ghi trùng khi Telegram gửi lại update
    if (isDuplicate(`${chatId}:${msg.message_id}`)) return true;

    const { ok, data, missing } = parsePayment(raw);

    if (!ok) {
      if (ERROR_TAB) {
        await enqueueWrite(() =>
          appendToTab(ERROR_TAB, [
            formatNowVN(),
            chatId,
            String(msg.message_id),
            ctx.from ? ctx.from.username || String(ctx.from.id) : "",
            String(raw).slice(0, 5000),
            missing.join(", "),
          ]),
        ).catch((e) => console.error("Không ghi được sheet lỗi:", e.message));
      }

      await warnInvalid(ctx, missing);
      return true;
    }

    await enqueueWrite(() => appendToTab(LEDGER_TAB, buildRow(data, ctx)));

    try {
      await ctx.reply("✅ Đã ghi", {
        reply_to_message_id: msg.message_id,
      });
    } catch (_) {}

    return true;
  } catch (err) {
    console.error("❌ Lỗi xử lý bảng chuyển khoản:", err);
    try {
      await notifyAdmins(
        ctx,
        `${err.message}\n\nTin nhắn: ${
          ctx.message ? ctx.message.text || ctx.message.caption || "" : ""
        }`,
      );
    } catch (_) {}
    return true;
  }
}

module.exports = {
  handleLedgerMessage,
  parsePayment,
  parseDateTime,
  parseMoney,
  HEADER,
};
