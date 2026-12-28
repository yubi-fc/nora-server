#!/bin/sh
# YUBi FC 部屋サーバー（Mac / Linux 用）。始め方: ターミナルで、このフォルダーに移動してから  sh start.sh
# Node.js（22 以上）と cloudflared がなければ、公式の配布元から runtime フォルダーに取る。PC のほかの場所は変えない
cd "$(dirname "$0")" || exit 1

NODE_VER=26.15.1
CF_VER=2026.12.2
# 公式に公開されている SHA-256。版を変えるときは、ここも合わせる
sums() {
  case "$1" in
    node-darwin-arm64) echo 61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
    node-darwin-x64) echo e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32 ;;
    node-linux-arm64) echo 445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    node-linux-x64) echo 1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
    cloudflared-darwin-arm64) echo 9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3 ;;
    cloudflared-darwin-amd64) echo f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97 ;;
    cloudflared-linux-arm64) echo 4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947 ;;
    cloudflared-linux-amd64) echo 758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2 ;;
  esac
}

stop() { rm -rf runtime/part; echo; echo "$1"; echo "自分で入れて始めることもできます。README.md の「Mac と Linux」を見てください。"; exit 1; }

# fetch <sums の名前> <URL>: runtime/part/file に取り、SHA-256 が合うものだけを通す
fetch() {
  rm -rf runtime/part; mkdir -p runtime/part || stop "このフォルダーに書き込めません。"
  echo "取得しています: $2"
  if command -v curl >/dev/null 2>&1; then curl -fL --proto '=https' --proto-redir '=https' --connect-timeout 20 --progress-bar -o runtime/part/file "$2"
  elif command -v wget >/dev/null 2>&1; then wget -O runtime/part/file "$2"
  else stop "curl も wget も見つからないため、取得できません。"; fi || stop "取得できませんでした。通信を確かめて、もう一度始めてください。"
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum < runtime/part/file); else got=$(shasum -a 256 < runtime/part/file); fi
  [ "${got%% *}" = "$(sums "$1")" ] || stop "取得したファイルが、公式のものと一致しません。使わずに消しました。"
}

case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) os= ;; esac
case "$(uname -m)" in arm64 | aarch64) cpu=arm64; cf=arm64 ;; x86_64 | amd64) cpu=x64; cf=amd64 ;; *) cpu= ;; esac
known() { [ -n "$os" ] && [ -n "$cpu" ] || stop "この PC（$(uname -s) $(uname -m)）用の $1 は、自動では取得できません。"; }
new_enough() { [ "$("$1" -p 'process.versions.node.split(".")[0] >= 22 ? 1 : 0' 2>/dev/null)" = 1 ]; }

NODE=$(command -v node)
if [ -z "$NODE" ] || ! new_enough "$NODE"; then
  NODE="$PWD/runtime/node-$NODE_VER/bin/node"
  if [ ! -x "$NODE" ]; then
    known "Node.js"
    name="node-v$NODE_VER-$os-$cpu"
    fetch "node-$os-$cpu" "https://nodejs.org/dist/v$NODE_VER/$name.tar.gz"
    tar -xzf runtime/part/file -C runtime/part "$name/bin/node" "$name/LICENSE" || stop "Node.js を展開できませんでした。"
    new_enough "runtime/part/$name/bin/node" || stop "取得した Node.js が、この PC では動きません。"
    rm -rf runtime/node-*; mv "runtime/part/$name" "runtime/node-$NODE_VER" || stop "Node.js を置けませんでした。"
  fi
fi

if [ -z "$CLOUDFLARED" ]; then CLOUDFLARED=$(command -v cloudflared); fi
if [ -z "$CLOUDFLARED" ]; then
  CLOUDFLARED="$PWD/runtime/cloudflared-$CF_VER"
  if [ ! -x "$CLOUDFLARED" ]; then
    known "cloudflared"
    url="https://github.com/cloudflare/cloudflared/releases/download/$CF_VER/cloudflared-$os-$cf"
    if [ "$os" = darwin ]; then
      fetch "cloudflared-$os-$cf" "$url.tgz"
      tar -xzf runtime/part/file -C runtime/part cloudflared || stop "cloudflared を展開できませんでした。"
    else
      fetch "cloudflared-$os-$cf" "$url"
      mv runtime/part/file runtime/part/cloudflared
    fi
    chmod +x runtime/part/cloudflared
    runtime/part/cloudflared --version >/dev/null 2>&1 || stop "取得した cloudflared が、この PC では動きません。"
    rm -f runtime/cloudflared-*; mv runtime/part/cloudflared "$CLOUDFLARED" || stop "cloudflared を置けませんでした。"
  fi
fi
rm -rf runtime/part
export CLOUDFLARED OPEN=1

"$NODE" update.js
exec "$NODE" server.js
