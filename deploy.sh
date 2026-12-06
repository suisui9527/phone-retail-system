#!/usr/bin/env bash
# 手机零售销售系统 — 阿里云轻量应用服务器一键部署脚本
# DEPLOY_SCRIPT_VERSION=jsdelivr-fetch-v3
# 用法（在服务器上以 root 运行）：
#   bash deploy.sh
# 幂等：重复运行会拉取最新代码、重新构建、重新迁移、重启服务，不会丢数据。
set -euo pipefail
cd /tmp

APP_DIR=/opt/phone-retail
REPO=https://github.com/suisui9527/phone-retail-system.git
ENV_FILE=$APP_DIR/.env
PORT=3001

echo "== 1/8 交换分区（1G 内存构建需要） =="
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
echo "swap ok: $(free -m | awk '/Swap/{print $2}') MB"

echo "== 2/8 安装基础软件（Node 20 / PostgreSQL / nginx / git） =="
export DEBIAN_FRONTEND=noninteractive
# Ubuntu 自动更新可能正占用 dpkg 锁：apt 失败就等 20 秒重试，最多 10 分钟
APT_OK=0
for i in $(seq 1 30); do
  if apt-get update -y; then APT_OK=1; break; fi
  echo "apt 被占用，20 秒后重试（$i/30）..."
  sleep 20
done
[ "$APT_OK" = "1" ] || { echo "apt-get update 多次重试仍失败"; exit 1; }
apt-get install -y curl git nginx postgresql postgresql-contrib ca-certificates xz-utils
if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" != "20" ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - || true
  apt-get install -y nodejs || true
fi
if ! command -v node >/dev/null; then
  echo "NodeSource 不可达，改用 npmmirror 的 Node 二进制包"
  curl -fsSL https://npmmirror.com/mirrors/node/v20.18.1/node-v20.18.1-linux-x64.tar.xz -o /tmp/node.tar.xz
  tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
fi
# 国内 npm 镜像（GitHub/npmjs 在部分国内服务器上会被重置连接）
npm config set registry https://registry.npmmirror.com
echo "node $(node -v) / npm $(npm -v) / psql $(psql --version)"

echo "== 3/8 数据库（本地 PostgreSQL） =="
systemctl enable --now postgresql
if [ ! -f "$ENV_FILE" ]; then
  DB_PASS="$(openssl rand -hex 16)"
  SESSION_SECRET="$(openssl rand -hex 32)"
  sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='phone_retail'" | grep -q 1 \
    || sudo -u postgres psql -c "CREATE ROLE phone_retail LOGIN PASSWORD '$DB_PASS'"
  sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='phone_retail'" | grep -q 1 \
    || sudo -u postgres psql -c "CREATE DATABASE phone_retail OWNER phone_retail"
  mkdir -p "$APP_DIR"
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=$PORT
DATABASE_URL=postgres://phone_retail:$DB_PASS@127.0.0.1:5432/phone_retail
SESSION_SECRET=$SESSION_SECRET
EOF
  chmod 600 "$ENV_FILE"
  echo "数据库已创建，密码保存在 $ENV_FILE"
else
  echo ".env 已存在，沿用原数据库密码与 SESSION_SECRET"
fi
set -a; . "$ENV_FILE"; set +a

echo "== 4/8 拉取代码 =="
# 代码获取：优先用 jsDelivr 逐文件拉取（GitHub 直连在该服务器上会被重置）
fetch_code_jsdelivr() {
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    mkdir -p "$APP_DIR/$(dirname "$f")"
    ok=0
    for a in 1 2 3; do
      if curl -fsSL --max-time 30 "https://cdn.jsdelivr.net/gh/suisui9527/phone-retail-system@main/$f" -o "$APP_DIR/$f"; then ok=1; break; fi
      sleep 5
    done
    if [ "$ok" != "1" ]; then
      for a in 1 2 3; do
        if curl -fsSL --max-time 30 "https://mirror.ghproxy.com/https://raw.githubusercontent.com/suisui9527/phone-retail-system/main/$f" -o "$APP_DIR/$f"; then ok=1; break; fi
        sleep 5
      done
    fi
    [ "$ok" = "1" ] || { echo "下载失败: $f"; return 1; }
  done <<'MANIFEST'
.env.example
.gitignore
ENDPOINTS-aftersales.md
ENDPOINTS-assets.md
ENDPOINTS-carrier.md
ENDPOINTS-distribution.md
ENDPOINTS-finance.md
ENDPOINTS-inventory-ext.md
ENDPOINTS-marketing.md
ENDPOINTS-member-ext.md
ENDPOINTS-ops.md
ENDPOINTS-purchase.md
ENDPOINTS-recycle.md
ENDPOINTS-reports.md
ENDPOINTS-subsidy.md
README.md
SPEC-artifact-v26.md
client/index.html
client/package-lock.json
client/package.json
client/src/App.tsx
client/src/api.ts
client/src/components/ui.tsx
client/src/index.css
client/src/lib/safeStorage.ts
client/src/main.tsx
client/src/pages/Aftersales.tsx
client/src/pages/Assets.tsx
client/src/pages/Auth.tsx
client/src/pages/Carrier.tsx
client/src/pages/Dashboard.tsx
client/src/pages/Distribution.tsx
client/src/pages/Finance.tsx
client/src/pages/Inventory.tsx
client/src/pages/Manage.tsx
client/src/pages/Marketing.tsx
client/src/pages/Members.tsx
client/src/pages/Ops.tsx
client/src/pages/Orders.tsx
client/src/pages/Platform.tsx
client/src/pages/Pos.tsx
client/src/pages/Products.tsx
client/src/pages/Recycle.tsx
client/src/pages/Reports.tsx
client/src/pages/Subsidy.tsx
client/src/pages/Workbench.tsx
client/src/pages/modShared.tsx
client/src/vite-env.d.ts
client/tsconfig.json
client/vite.config.ts
deploy.sh
drizzle.config.ts
drizzle/0001_initial.sql
drizzle/0002_v26_modules.sql
drizzle/0002_carrier_monthly_settlements.sql
drizzle/0003_store_accounts_transfer_orders.sql
drizzle/0004_batch5_cost_returns_invoice_red.sql
drizzle/0005_batch6_member_tiers.sql
drizzle/0006_batch6b_order_points_rate.sql
drizzle/0007_batch7_roles_regions_accounts.sql
drizzle/0008_batch8_docs_inventory.sql
drizzle/0009_batch10_carrier_recon_prepaid.sql
drizzle/0010_batch11_doc_edit_void.sql
drizzle/0011_carrier_store_scope.sql
drizzle/0012_batch12_carrier_payroll.sql
drizzle/0013_batch13_target_operator.sql
drizzle/0014_batch14_warehouse_returns.sql
drizzle/0015_rent_rule_threshold_metric.sql
drizzle/0016_batch16_coupon_product_restriction.sql
drizzle/0017_batch17_store_avg_costs.sql
drizzle/0018_batch18_cost_adjustments.sql
drizzle/0019_batch19_serial_biz_status.sql
drizzle/0020_batch20_unit_types.sql
drizzle/0021_batch21_multiplier_events.sql
drizzle/0022_batch22_rule_category_active.sql
drizzle/0023_batch29_dist_exchange_out_price.sql
drizzle/0024_batch30_deepdig_followup.sql
drizzle/meta/0002_snapshot.json
drizzle/meta/0003_snapshot.json
drizzle/meta/0004_snapshot.json
drizzle/meta/0005_snapshot.json
drizzle/meta/0006_snapshot.json
drizzle/meta/0007_snapshot.json
drizzle/meta/0008_snapshot.json
drizzle/meta/0009_snapshot.json
drizzle/meta/0010_snapshot.json
drizzle/meta/0011_snapshot.json
drizzle/meta/0012_snapshot.json
drizzle/meta/0013_snapshot.json
drizzle/meta/0014_snapshot.json
drizzle/meta/0015_snapshot.json
drizzle/meta/0016_snapshot.json
drizzle/meta/0017_snapshot.json
drizzle/meta/0018_snapshot.json
drizzle/meta/0019_snapshot.json
drizzle/meta/0020_snapshot.json
drizzle/meta/0021_snapshot.json
drizzle/meta/0022_snapshot.json
drizzle/meta/_journal.json
package-lock.json
package.json
render.yaml
server/src/auth.ts
server/src/db/index.ts
server/src/db/schema.ts
server/src/index.ts
server/src/routes.ts
server/src/routes/aftersales.ts
server/src/routes/assets.ts
server/src/routes/carrier.ts
server/src/routes/common.ts
server/src/routes/distribution.ts
server/src/routes/finance.ts
server/src/routes/inventory-ext.ts
server/src/routes/marketing.ts
server/src/routes/member-ext.ts
server/src/routes/ops.ts
server/src/routes/purchase.ts
server/src/routes/recycle.ts
server/src/routes/reports.ts
server/src/routes/subsidy.ts
server/src/routes/uploads.ts
server/tsconfig.json
MANIFEST
}
[ -f "$ENV_FILE" ] && cp "$ENV_FILE" /tmp/phone-retail-env.bak
if [ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/server/src/index.ts" ] && [ -f "$APP_DIR/client/package.json" ]; then
  echo "代码已存在且完整，跳过拉取"
elif [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only || echo "git pull 失败（网络），沿用本地代码继续"
else
  [ -d "$APP_DIR" ] && rm -rf "$APP_DIR"
  mkdir -p "$APP_DIR"
  if ! fetch_code_jsdelivr; then
    echo "jsDelivr 拉取失败，改试 git clone"
    rm -rf "$APP_DIR"
    git clone "$REPO" "$APP_DIR" \
      || git clone "https://gitclone.com/github.com/suisui9527/phone-retail-system.git" "$APP_DIR" \
      || git clone "https://mirror.ghproxy.com/https://github.com/suisui9527/phone-retail-system.git" "$APP_DIR" \
      || { echo "代码拉取全部失败"; exit 1; }
  fi
  [ -f /tmp/phone-retail-env.bak ] && cp /tmp/phone-retail-env.bak "$ENV_FILE"
  set -a; . "$ENV_FILE"; set +a
fi
echo "代码就绪：$(find "$APP_DIR" -type f | wc -l) 个文件"

echo "== 5/8 安装依赖并构建 =="
export NODE_OPTIONS=--max-old-space-size=512
cd "$APP_DIR"
npm install --include=dev --no-audit --no-fund
cd "$APP_DIR/client" && npm install --include=dev --no-audit --no-fund
cd "$APP_DIR" && npm run build

echo "== 6/8 数据库迁移 =="
cd "$APP_DIR"
npm run migrate

echo "== 7/8 系统服务 + nginx 反向代理 =="
cat > /etc/systemd/system/phone-retail.service <<EOF
[Unit]
Description=手机零售销售系统
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node $APP_DIR/server/dist/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now phone-retail

cat > /etc/nginx/sites-available/phone-retail <<EOF
server {
    listen 80;
    server_name _;
    client_max_body_size 20m;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/phone-retail /etc/nginx/sites-enabled/phone-retail
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl enable --now nginx && systemctl reload nginx

echo "== 8/8 自检 =="
sleep 3
systemctl is-active --quiet phone-retail && echo "服务运行中" || { echo "服务未启动"; systemctl status phone-retail --no-pager | head -30; exit 1; }
curl -fsS -o /dev/null -w "本地访问 HTTP %{http_code}\n" http://127.0.0.1:$PORT/
PUBLIC_IP="$(curl -fsS https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
echo "部署完成。访问地址：http://$PUBLIC_IP/ （首次打开请先创建超级管理员账号）"
echo "注意：轻量应用服务器控制台防火墙需放行 80 端口；试用期至 2027-01-05，到期前请续费或迁移。"
