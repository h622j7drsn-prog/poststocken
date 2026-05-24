# PostStock 本番公開手順

この版は、ログイン、Stripe Checkout、Stripe Webhook、サーバー側の無料利用回数管理に対応しています。

## 起動

```sh
npm start
```

初期状態では `http://localhost:3000` で起動します。

## 独自ドメイン

独自ドメインで公開する場合は [DOMAIN_SETUP.md](/Users/martha/Documents/Codex/2026-05-24/30-1-3/DOMAIN_SETUP.md) を見てください。

## 必須環境変数

```sh
APP_URL=https://poststocken.com
STRIPE_SECRET_KEY=sk_live_xxx
STRIPE_PRICE_ID=price_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
NODE_ENV=production
```

`STRIPE_PRICE_ID` は月額2,980円のRecurring Price IDを設定してください。

## メール通知

メール送信は `EMAIL_PROVIDER` で切り替えます。

### Resend

```sh
EMAIL_PROVIDER=resend
RESEND_API_KEY=re_xxx
EMAIL_FROM="PostStock <notify@your-domain.com>"
```

### SendGrid

```sh
EMAIL_PROVIDER=sendgrid
SENDGRID_API_KEY=SG.xxx
EMAIL_FROM="PostStock <notify@your-domain.com>"
```

### SES

このMVPではAWS署名処理をアプリ本体に持たせず、Lambda/API Gatewayなどで作ったSES送信用エンドポイントへ委譲する形です。

```sh
EMAIL_PROVIDER=ses
AWS_SES_ENDPOINT_URL=https://your-ses-mailer.example.com/send
EMAIL_FROM="PostStock <notify@your-domain.com>"
```

ローカル確認やメール送信なしの検証では、未設定または以下でコンソール出力になります。

```sh
EMAIL_PROVIDER=console
```

## Stripe Webhook

Stripe DashboardでWebhookエンドポイントを作成します。

```text
https://poststocken.com/api/stripe/webhook
```

購読状態の更新に使うイベント:

```text
checkout.session.completed
customer.subscription.deleted
customer.subscription.paused
invoice.payment_failed
```

## 決済フロー

1. ユーザーがログインします。
2. `/api/checkout` がStripe Checkout Sessionを作成します。
3. 決済完了後、Stripeが `/api/stripe/webhook` に通知します。
4. Webhook署名を検証して、該当ユーザーを `paid` に更新します。

## 無料利用制限

無料ユーザーはサーバー側で3回まで生成できます。ブラウザのlocalStorageではなく、`data/db.json` のユーザーごとに `freeUsed` を保存します。

## 継続率改善機能

ログイン後、以下の情報もサーバー側に保存します。

```text
保存済み投稿
投稿ステータス: draft / scheduled / posted / archived
お気に入り
反応メモ
通知設定
自動提案の元になるテーマ履歴
```

通知設定は `/api/notifications` に保存されます。通知ワーカーは以下を送信対象にします。

```text
weeklyPrep: 毎週月曜の投稿準備リマインド
unusedDraft: 保存から3日以上たった下書きのリマインド
monthlyReview: 月末の投稿数ふりかえり
sevenDayInactive: 7日未ログイン時の再開提案
```

## cron ワーカー

外部cronから以下をPOSTしてください。

```text
POST https://poststocken.com/api/cron/notifications
Authorization: Bearer CRON_SECRET
Content-Type: application/json

{"dryRun":false}
```

必要な環境変数:

```sh
CRON_SECRET=長いランダム文字列
```

ドライラン:

```sh
curl -X POST https://poststocken.com/api/cron/notifications \
  -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"dryRun":true}'
```

Render、Railway、Fly.ioなどでサーバー内蔵ワーカーを使う場合は以下を設定します。

```sh
ENABLE_NOTIFICATION_WORKER=true
WORKER_INTERVAL_MINUTES=60
```

VercelやCloudflare Pagesのようなサーバーレス環境では、内蔵ワーカーではなくプラットフォームのcron機能で `/api/cron/notifications` を叩く構成にしてください。

## データ保存について

このMVPは追加依存なしで動かすため、`data/db.json` に保存します。本番で複数台構成や堅牢な運用をする場合は、PostgreSQL、MySQL、SQLite、Redisなどに置き換えてください。
