// =========================================================
// Apps Script Web App - nhận dữ liệu từ bot Telegram
// =========================================================
// Cách dùng:
// 1. Vào https://script.google.com/home/create
// 2. Dán nội dung này vào file Code.gs (thay code mặc định)
// 3. Sửa SPREADSHEET_ID bên dưới thành ID sheet của bạn
// 4. Deploy > New deployment > Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 5. Copy Web app URL dán vào GOOGLE_APPS_SCRIPT_URL trong .env
// =========================================================

const SPREADSHEET_ID = "DAN_ID_SHEET_VAO_DAY";

function doGet(e) {
  return json({ ok: true, message: "Bot ledger web app is running." });
}

function doPost(e) {
  try {
    const body = typeof e.postData === "object" && e.postData.contents
      ? JSON.parse(e.postData.contents)
      : {};

    if (body.action !== "append") {
      throw new Error("action không hợp lệ");
    }

    const tab = String(body.tab || "").trim();
    if (!tab) {
      throw new Error("Thiếu tên sheet (tab)");
    }

    const row = body.row;
    if (!Array.isArray(row)) {
      throw new Error("row phải là mảng");
    }

    const spreadsheetId = String(body.spreadsheetId || SPREADSHEET_ID).trim();
    if (!spreadsheetId || spreadsheetId.startsWith("DAN_ID_")) {
      throw new Error("Chưa cấu hình SPREADSHEET_ID trong Apps Script");
    }

    const ss = SpreadsheetApp.openById(spreadsheetId);
    let sheet = ss.getSheetByName(tab);
    if (!sheet) {
      sheet = ss.insertSheet(tab);
      sheet.appendRow([
        "Thời điểm nhận",
        "Mã NV",
        "Họ tên",
        "Số tiền",
        "Tài khoản",
        "Ngày giờ CK",
        "Ngày giờ CK (gốc)",
        "Nội dung gốc",
        "Người gửi",
        "Chat ID",
        "Message ID",
      ]);
    }

    sheet.appendRow(row);

    return json({ ok: true, tab: tab, rowCount: sheet.getLastRow() });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
