#!/usr/bin/env bash
# 手机零售销售系统 — 阿里云轻量应用服务器一键部署脚本
# 用法（在服务器上以 root 运行）：
#   bash deploy.sh
# 幂等：重复运行会拉取最新代码、重新构建、重新迁移、重启服务，不会丢数据。
set -euo pipefail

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
apt-get update -y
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
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only || echo "git pull 失败（网络），沿用本地代码继续"
else
  [ -f "$ENV_FILE" ] && cp "$ENV_FILE" /tmp/phone-retail-env.bak
  [ -d "$APP_DIR" ] && rm -rf "$APP_DIR"
  if ! git clone "$REPO" "$APP_DIR"; then
    echo "GitHub 克隆失败，改用国内镜像源"
    git clone "https://gitclone.com/github.com/suisui9527/phone-retail-system.git" "$APP_DIR" \
      || git clone "https://mirror.ghproxy.com/https://github.com/suisui9527/phone-retail-system.git" "$APP_DIR"
  fi
  [ -f /tmp/phone-retail-env.bak ] && cp /tmp/phone-retail-env.bak "$ENV_FILE"
  set -a; . "$ENV_FILE"; set +a
fi
echo "代码版本：$(git -C "$APP_DIR" rev-parse --short HEAD)"

echo "== 5/8 安装依赖并构建 =="
export NODE_OPTIONS=--max-old-space-size=512
cd "$APP_DIR"
npm install --include=dev --no-audit --no-fund
cd "$APP_DIR/client" && npm install --no-audit --no-fund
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
