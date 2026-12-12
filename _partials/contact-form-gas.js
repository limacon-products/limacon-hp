/**
 * ============================================================================
 *  株式会社Limaçon お問い合わせフォーム バックエンド (Google Apps Script)
 * ============================================================================
 *
 *  構成: ブラウザ(contact.html + reCAPTCHA v3)
 *          → fetch(POST) → このGAS(Web App)
 *          → reCAPTCHA検証 → Microsoft Graph API
 *          → info@limacon.co.jp として送信
 *            ・社内通知メール（TO_EMAIL 宛）
 *            ・サンキューメール（送信者宛）
 *
 *  ■ このファイルはリポジトリ上の「正本」です。
 *    GAS エディタにコピペして使ってください（直接 import はされません）。
 *
 *  ■ 機密値はコードに書かない。GAS の「スクリプト プロパティ」に登録する:
 *      GASエディタ → ⚙️プロジェクトの設定 → スクリプト プロパティ
 *        TENANT_ID         … Entra: ディレクトリ(テナント)ID
 *        CLIENT_ID         … Entra: アプリケーション(クライアント)ID
 *        CLIENT_SECRET     … Entra: クライアントシークレットの「値」
 *        RECAPTCHA_SECRET  … reCAPTCHA v3 の Secret Key
 *
 *  ■ デプロイ（初回）:
 *      デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *        次のユーザーとして実行: 自分(info@limacon.co.jp)
 *        アクセスできるユーザー: 全員  ★必須(CORS回避)
 *      → 発行された Web App URL を contact.html の GAS_ENDPOINT に設定
 *
 *  ■ このファイルを直したとき（更新）:
 *      GAS に貼り直して保存 → デプロイを管理 → 既存デプロイの編集(鉛筆)
 *      → バージョン「新バージョン」→ デプロイ（URL は変わらない）
 *      ★「新しいデプロイ」で URL を変えた場合は、古いデプロイを必ずアーカイブする
 *        （古い URL は古いコードのまま動き続け、対策をすり抜けられる）
 *
 *  ■ 悪用対策（2026-12 追加）:
 *      このフォームは「入力されたアドレス宛に自動返信する」ため、対策が無いと
 *      第三者あての迷惑メール送信に使われうる。CONFIG の下記で歯止めをかける。
 *        RECAPTCHA_HOSTNAMES / MAX_BODY_CHARS / MAX_LEN /
 *        ECHO_MESSAGE_IN_THANKYOU / RATE_LIMIT_*
 *
 *  ============================================================================
 */

/* ===== 設定（会社固有・公開してOKな値）===== */
var CONFIG = {
  SENDER_EMAIL:     'info@limacon.co.jp',          // Graph で送信元にするアドレス(Exchangeに存在必須)
  TO_EMAIL:         'info@limacon.co.jp',          // 社内通知メールの宛先
  FROM_NAME:        '株式会社Limaçon',              // 差出人表示名
  COMPANY_NAME:     '株式会社Limaçon',              // 本文で使う会社名
  COMPANY_URL:      'https://limacon.co.jp/',       // サンキューメール末尾のURL
  SUBJECT_PREFIX:   '【HP問い合わせ】',              // 社内通知メールの件名プレフィックス
  THANKYOU_SUBJECT: '【株式会社Limaçon】お問い合わせを受け付けました',
  REPLY_DEADLINE:   '3営業日以内',                  // サンキューメールに記載する返信目安
  SUPPORT_HOURS:    '平日 10:00〜19:00（祝日・年末年始を除く）',
  SUPPORT_TEL:      '03-6821-0177',

  ENABLE_RECAPTCHA:    true,   // reCAPTCHA v3 検証を行うか
  RECAPTCHA_MIN_SCORE: 0.5,    // このスコア未満は弾く（0.0〜1.0）
  RECAPTCHA_ACTION:    'contact_submit', // フロントの grecaptcha.execute の action と一致させる

  ENABLE_THANKYOU: true,       // 送信者へのサンキューメールを送るか

  /* ── 悪用対策 ── */
  RECAPTCHA_HOSTNAMES: ['limacon.co.jp', 'www.limacon.co.jp'], // このサイトで発行されたトークンだけ通す
  MAX_BODY_CHARS: 20000,       // 受け付ける POST 本文の上限（文字数）
  MAX_LEN: { category: 40, name: 60, company: 100, email: 254, tel: 30, message: 4000 }, // contact.html の maxlength と揃える
  ECHO_MESSAGE_IN_THANKYOU: false, // サンキューメールに「お問い合わせ内容」を載せるか（false 推奨）
  RATE_LIMIT_TOTAL_PER_HOUR: 30,     // フォーム全体の 1 時間あたり送信上限
  RATE_LIMIT_PER_EMAIL_PER_HOUR: 3   // 同じメールアドレスの 1 時間あたり送信上限
};

/* ===== Graph 定数 ===== */
var GRAPH_TOKEN_URL = 'https://login.microsoftonline.com/%TENANT%/oauth2/v2.0/token';
var GRAPH_SEND_URL  = 'https://graph.microsoft.com/v1.0/users/%SENDER%/sendMail';
var RECAPTCHA_VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

/* ============================================================================
 *  エントリポイント
 * ========================================================================== */

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    if (raw.length > CONFIG.MAX_BODY_CHARS) {
      return reject_('invalid', 'body too large: ' + raw.length);
    }
    var data = parsePayload_(raw);

    // 1) 入力チェック（必須・文字数・形式・URL）
    var v = validate_(data);
    if (!v.ok) {
      return reject_('invalid', v.detail);
    }

    // 2) reCAPTCHA 検証
    if (CONFIG.ENABLE_RECAPTCHA) {
      var rc = verifyRecaptcha_(data.token);
      if (!rc.ok) {
        return reject_('recaptcha', rc.detail);
      }
    }

    // 3) 送信回数の上限（全体 / 同じメールアドレス）
    var limited = checkRateLimit_(data.email);
    if (limited) {
      return reject_('rate', limited);
    }

    // 4) Graph トークン取得
    var token = getGraphToken_();

    // 5) 社内通知メール送信
    sendMailViaGraph_(token, {
      to:      CONFIG.TO_EMAIL,
      subject: CONFIG.SUBJECT_PREFIX + buildSubject_(data),
      body:    buildAdminBody_(data),
      replyTo: data.email
    });

    // 6) サンキューメール送信（任意）
    if (CONFIG.ENABLE_THANKYOU && data.email) {
      try {
        sendMailViaGraph_(token, {
          to:      data.email,
          subject: CONFIG.THANKYOU_SUBJECT,
          body:    buildThankYouBody_(data),
          replyTo: CONFIG.TO_EMAIL
        });
      } catch (tyErr) {
        // 社内通知は届いているので、サンキュー失敗は成功扱い（再送で通知が二重になるのを防ぐ）
        Logger.log('thank-you mail failed: ' + tyErr);
      }
    }

    return jsonOut_({ ok: true });

  } catch (err) {
    // 失敗詳細はGASの実行ログにのみ残す（Microsoft 側の応答文などを外へ返さない）
    Logger.log('doPost error: ' + (err && err.stack ? err.stack : err));
    return jsonOut_({ ok: false, error: 'server' });
  }
}

// 拒否の応答。外へ返すのは分類（invalid / recaptcha / rate）だけで、
// 詳しい理由は GAS の実行ログにだけ残す
function reject_(code, detail) {
  Logger.log('reject ' + code + ': ' + detail);
  return jsonOut_({ ok: false, error: code });
}

// 動作確認用（ブラウザでURLを直接開くと表示される）
function doGet(e) {
  return jsonOut_({ ok: true, service: 'Limacon contact form', method: 'use POST' });
}

/* ============================================================================
 *  入力処理
 * ========================================================================== */

function parsePayload_(raw) {
  var obj;
  try { obj = JSON.parse(raw); } catch (x) { obj = {}; }
  if (!obj || typeof obj !== 'object') obj = {};
  return {
    category: oneLine_(obj.category),
    name:     oneLine_(obj.name),
    company:  oneLine_(obj.company),
    email:    oneLine_(obj.email),
    tel:      oneLine_(obj.tel),
    message:  str_(obj.message).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim(),
    agree:    obj.agree === true || obj.agree === 'true',
    token:    str_(obj.token).slice(0, 4000)
  };
}

function validate_(d) {
  if (!d.name)    return { ok: false, detail: 'name required' };
  if (!d.email)   return { ok: false, detail: 'email required' };
  if (!d.message) return { ok: false, detail: 'message required' };
  if (!d.agree)   return { ok: false, detail: 'agreement required' };

  // 文字数の上限
  for (var k in CONFIG.MAX_LEN) {
    if (d[k].length > CONFIG.MAX_LEN[k])
      return { ok: false, detail: 'too long: ' + k + ' (' + d[k].length + ')' };
  }

  // メールアドレスの形式
  if (!/^[^\s@<>(),;:"\\]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(d.email))
    return { ok: false, detail: 'email invalid' };

  // 1 行項目（サンキューメールにも載る）に URL を書かせない
  var oneLineKeys = ['category', 'name', 'company', 'tel'];
  for (var i = 0; i < oneLineKeys.length; i++) {
    if (looksLikeUrl_(d[oneLineKeys[i]]))
      return { ok: false, detail: 'url in ' + oneLineKeys[i] };
  }

  // 簡易スパム対策: 本文に URL が 3 つ以上あれば拒否
  if ((d.message.match(/https?:\/\//gi) || []).length >= 3)
    return { ok: false, detail: 'too many URLs' };

  return { ok: true };
}

function looksLikeUrl_(v) {
  return /https?:|:\/\/|www\./i.test(v);
}

/* ============================================================================
 *  送信回数の上限
 *  超えていたら理由の文字列、問題なければ '' を返す。
 *  CacheService の 1 時間カウンタ（厳密ではないが、大量送信の歯止めには十分）
 * ========================================================================== */

function checkRateLimit_(email) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(5000);
  } catch (x) {
    return 'lock timeout';
  }
  try {
    var cache = CacheService.getScriptCache();
    var hour = Math.floor(Date.now() / 3600000);
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email.toLowerCase());
    var mailKey = 'rl_m_' + hour + '_' + Utilities.base64EncodeWebSafe(digest).slice(0, 24);
    var totalKey = 'rl_t_' + hour;
    var total = parseInt(cache.get(totalKey) || '0', 10);
    var perMail = parseInt(cache.get(mailKey) || '0', 10);
    if (total >= CONFIG.RATE_LIMIT_TOTAL_PER_HOUR) return 'total limit (' + total + ')';
    if (perMail >= CONFIG.RATE_LIMIT_PER_EMAIL_PER_HOUR) return 'per-email limit (' + perMail + ')';
    cache.put(totalKey, String(total + 1), 3700);
    cache.put(mailKey, String(perMail + 1), 3700);
    return '';
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 *  reCAPTCHA v3 検証
 * ========================================================================== */

function verifyRecaptcha_(token) {
  if (!token) return { ok: false, detail: 'no token' };
  var secret = prop_('RECAPTCHA_SECRET');
  if (!secret) throw new Error('RECAPTCHA_SECRET not set in script properties');

  var res = UrlFetchApp.fetch(RECAPTCHA_VERIFY_URL, {
    method: 'post',
    payload: { secret: secret, response: token },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return { ok: false, detail: 'siteverify HTTP ' + res.getResponseCode() };
  var body = JSON.parse(res.getContentText() || '{}');

  if (!body.success) return { ok: false, detail: 'verify failed: ' + JSON.stringify(body['error-codes'] || []) };
  if (body.action !== CONFIG.RECAPTCHA_ACTION)
    return { ok: false, detail: 'action mismatch: ' + body.action };
  if (CONFIG.RECAPTCHA_HOSTNAMES.indexOf(body.hostname) === -1)
    return { ok: false, detail: 'hostname mismatch: ' + body.hostname };
  if (typeof body.score !== 'number' || body.score < CONFIG.RECAPTCHA_MIN_SCORE)
    return { ok: false, detail: 'low score: ' + body.score };

  return { ok: true, score: body.score };
}

/* ============================================================================
 *  Microsoft Graph: トークン取得 & メール送信
 * ========================================================================== */

function getGraphToken_() {
  var tenant = prop_('TENANT_ID');
  var client = prop_('CLIENT_ID');
  var secret = prop_('CLIENT_SECRET');
  if (!tenant || !client || !secret)
    throw new Error('TENANT_ID / CLIENT_ID / CLIENT_SECRET must be set in script properties');

  var url = GRAPH_TOKEN_URL.replace('%TENANT%', encodeURIComponent(tenant));
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    payload: {
      client_id:     client,
      client_secret: secret,
      scope:         'https://graph.microsoft.com/.default',
      grant_type:    'client_credentials'
    },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var body = JSON.parse(res.getContentText() || '{}');
  if (code !== 200 || !body.access_token) {
    throw new Error('token error HTTP ' + code + ': ' + res.getContentText());
  }
  return body.access_token;
}

function sendMailViaGraph_(token, mail) {
  var url = GRAPH_SEND_URL.replace('%SENDER%', encodeURIComponent(CONFIG.SENDER_EMAIL));
  var payload = {
    message: {
      subject: mail.subject,
      body: { contentType: 'Text', content: mail.body },
      toRecipients: [{ emailAddress: { address: mail.to } }],
      from: { emailAddress: { address: CONFIG.SENDER_EMAIL, name: CONFIG.FROM_NAME } }
    },
    saveToSentItems: true
  };
  if (mail.replyTo) {
    payload.message.replyTo = [{ emailAddress: { address: mail.replyTo } }];
  }

  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 202) {
    throw new Error('sendMail error HTTP ' + code + ': ' + res.getContentText());
  }
}

/* ============================================================================
 *  メール本文
 * ========================================================================== */

function buildSubject_(d) {
  var who = d.company ? (d.company + ' / ' + d.name) : d.name;
  return who + ' 様よりお問い合わせ';
}

function buildAdminBody_(d) {
  return [
    'ホームページのお問い合わせフォームより、以下の内容で送信がありました。',
    '',
    '──────────────────────────────',
    '■ お問い合わせ種別: ' + (d.category || '（未選択）'),
    '■ お名前        : ' + d.name,
    '■ 会社名        : ' + (d.company || '（未入力）'),
    '■ メールアドレス: ' + d.email,
    '■ 電話番号      : ' + (d.tel || '（未入力）'),
    '──────────────────────────────',
    '■ お問い合わせ内容:',
    d.message,
    '──────────────────────────────',
    '',
    '※ このメールは自動送信です。返信は送信者(' + d.email + ')宛に行ってください。'
  ].join('\n');
}

function buildThankYouBody_(d) {
  return [
    d.name + ' 様',
    '',
    'この度は' + CONFIG.COMPANY_NAME + 'へお問い合わせいただき、誠にありがとうございます。',
    'お問い合わせを受け付けました。',
    '担当者より' + CONFIG.REPLY_DEADLINE + 'にご返信いたしますので、今しばらくお待ちください。',
    '',
    '──────────────────────────────',
    '■ お問い合わせ種別: ' + (d.category || '（未選択）'),
    '■ お名前        : ' + d.name,
    '■ 会社名        : ' + (d.company || '（未入力）'),
    '■ メールアドレス: ' + d.email,
    '■ 電話番号      : ' + (d.tel || '（未入力）'),
    '■ お問い合わせ内容:',
    // 本文をそのまま載せると、他人のアドレス宛に好きな文章を送らせる手口に使われるため既定では載せない
    CONFIG.ECHO_MESSAGE_IN_THANKYOU
      ? d.message
      : '（フォームにご入力いただいた内容で承りました。\n　安全のため、このメールには記載しておりません）',
    '──────────────────────────────',
    '',
    '※ ' + CONFIG.REPLY_DEADLINE + 'を過ぎても返信がない場合は、お手数ですが',
    '　 下記までお電話にてお問い合わせください。',
    '',
    CONFIG.COMPANY_NAME,
    'TEL: ' + CONFIG.SUPPORT_TEL + '（' + CONFIG.SUPPORT_HOURS + '）',
    CONFIG.COMPANY_URL,
    '',
    '※ このメールは送信専用アドレスから自動送信されています。'
  ].join('\n');
}

/* ============================================================================
 *  ユーティリティ
 * ========================================================================== */

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function str_(v) {
  return (v == null) ? '' : String(v);
}

// 1 行項目は改行・制御文字を空白に置き換える（メールの件名や宛名行に改行を差し込ませない）
function oneLine_(v) {
  return str_(v).replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').trim();
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
