# セキュリティ用の 3 行（全ページ共通）

> **このファイルが必要になる場面**
> ページを **DesignCode で再生成すると、`<head>` のセキュリティ用の 3 行が消えます**。
> 再生成したページには、下の 3 行を必ず入れ直してください。新しいページを足すときも同じです。

GitHub Pages は応答ヘッダーを設定できないため、同じ役割を `<head>` 内の meta タグとスクリプトで持たせています。
全 7 ページ（index / company / contact / infosec / privacypolicy / recruit / 404）で同一です。

## 入れる場所

`<meta name="viewport" ...>` の**直後**（他の `<script>` より前）。
どれか既存のページ（例: `company.html`）の `<!-- セキュリティ: ... -->` から `</script>` までの 4 行をそのままコピーします。

## 3 行の役割

| 行 | 役割 |
|---|---|
| `Content-Security-Policy` | ページが読み込める先・通信できる先を、下表のものだけに制限する |
| `referrer` | 他サイトへ移動するとき、参照元として渡すのをドメイン名までにする |
| `<script>if(self!==top)...` | 他サイトの枠（iframe）の中に表示されたら、ページを隠す（クリックジャッキング対策） |

## 許可している外部の読み込み先

| 用途 | 許可先 |
|---|---|
| ページの実行部品（support.js が読み込む React） | `unpkg.com/react@18.3.1/`・`unpkg.com/react-dom@18.3.1/` |
| アクセス解析（Google Analytics） | `www.googletagmanager.com`・`*.google-analytics.com` ほか |
| フォームの不正送信対策（reCAPTCHA） | `www.google.com/recaptcha/`・`www.gstatic.com/recaptcha/`・`recaptcha.google.com` |
| フォームの送信先（GAS） | `*.google.com`・`script.googleusercontent.com` |
| フォント（Google Fonts） | `fonts.googleapis.com`・`fonts.gstatic.com` |

## 注意

- **外部サービスを新しく足すとき**（地図・動画の埋め込み、別の解析ツールなど）は、CSP に許可先を足さないと読み込まれません。
  画面が欠けたら、ブラウザの開発者ツールのコンソールに「Content Security Policy」と出ていないかを見ます。
- **support.js が読み込む React の版が変わったとき**は、CSP の `unpkg.com/react@18.3.1/` の版番号も合わせます（合わないとページが真っ白になります）。
- CSP に `'unsafe-inline'` と `'unsafe-eval'` が入っているのは、DesignCode の実行部品（support.js）がページ内のスクリプトを組み立てて動かす作りのためです。外せません。
- 他サイトの枠の中では表示されなくなります。DesignCode のプレビューなどで枠内に表示したい場合は、3 行目を外した版で確認してください。

*追加: 2026-12-13*
