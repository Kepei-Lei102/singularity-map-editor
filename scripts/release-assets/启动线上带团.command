#!/bin/bash
# 双击启动「线上带团」：一个进程同时发编辑器页面、转发玩家连接，再打开浏览器。
cd "$(dirname "$0")" || exit 1
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  for c in .runtime/node*/bin/node; do [ -x "$c" ] && NODE="$c" && break; done
fi
if [ -z "$NODE" ]; then
  echo "没找到 Node.js（需要 20 以上）。"
  echo "装法：到 https://nodejs.org 下 LTS 版装上，再双击一次。"
  read -r -p "按回车关闭……" _
  exit 1
fi
v="$("$NODE" -v)"; major="${v#v}"; major="${major%%.*}"
if [ "$major" -lt 20 ] 2>/dev/null; then
  echo "Node 版本太旧（$v），需要 20 以上。"
  read -r -p "按回车关闭……" _
  exit 1
fi
"$NODE" online.cjs --html "奇点之后地图编辑器.html" --assets .
result=$?
if [ "$result" -ne 0 ] && [ -t 0 ]; then read -r -p '启动失败，按回车关闭……' _; fi
exit "$result"
