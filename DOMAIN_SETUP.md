# 独自ドメイン設定手順

このツールは、独自ドメインを取得してホスティング先に接続すればWebサイトとして公開できます。

## おすすめドメイン案

空き状況は購入時に確認してください。

```text
poststocken.com
poststock.jp
poststock.app
poststock.tools
post-neta.jp
sns-poststocken.com
```

## 1. ドメインを購入する

購入はあなたの支払い情報が必要なので、以下のどれかで取得してください。

```text
Cloudflare Registrar
Google Domains移管先のSquarespace Domains
お名前.com
ムームードメイン
Namecheap
```

## 2. ホスティング先に独自ドメインを追加する

### Vercelの場合

VercelのProject SettingsからDomainsへ進み、取得したドメインを追加します。Vercel公式ドキュメントでは、プロジェクトにカスタムドメインを追加し、DNSレコードを設定して検証する流れです。

### Cloudflare Pagesの場合

Cloudflare PagesのCustom domainsからドメインを追加します。apex domainを使う場合、そのドメインが同じCloudflareアカウントのZoneになっている必要があります。

### Netlifyの場合

NetlifyのDomain managementからCustom domainを追加します。Netlify DNSを使う場合は、ネームサーバーをNetlify指定のものに変更します。

## 3. DNSを設定する

ホスティング先の指示に従って、以下のどちらかを設定します。

```text
Aレコード
CNAMEレコード
```

よくある構成:

```text
example.com      -> ホスティング先のA/ALIAS/ANAME
www.example.com  -> ホスティング先のCNAME
```

## 4. 環境変数を差し替える

本番環境の `APP_URL` を独自ドメインにします。

```sh
APP_URL=https://poststocken.com
```

例:

```sh
APP_URL=https://poststocken.com
```

## 5. StripeのURLを更新する

Stripe Dashboardで以下を独自ドメインに変更してください。

### Checkout成功URL

```text
https://poststocken.com/?checkout=success
```

### CheckoutキャンセルURL

```text
https://poststocken.com/?checkout=cancel
```

このアプリでは `/api/checkout` が `APP_URL` から自動生成します。

### Webhook URL

```text
https://poststocken.com/api/stripe/webhook
```

## 6. cron通知URLを更新する

外部cronを使う場合は、通知エンドポイントも独自ドメインにします。

```text
POST https://poststocken.com/api/cron/notifications
Authorization: Bearer CRON_SECRET
```

## 7. SSLを確認する

公開後、以下を確認してください。

```text
https://poststocken.com
https://www.poststocken.com
```

両方を使う場合は、片方を正規URLにリダイレクトする設定にしてください。おすすめは apex domain か `www` のどちらか一方に統一することです。

## 参考

- Cloudflare Pages custom domains: https://developers.cloudflare.com/pages/configuration/custom-domains/
- Vercel custom domains: https://vercel.com/docs/domains/set-up-custom-domain
- Netlify DNS/custom domains: https://docs.netlify.com/manage/domains/set-up-netlify-dns/
