# -*- coding: utf-8 -*-
"""在桌面创建"家庭银行"快捷方式（双击即用，无需命令行）。"""
import os
import pylnk3

PROJECT = r"D:\work\银行\family-bank"
TARGET = os.path.join(PROJECT, "node_modules", "electron", "dist", "electron.exe")
ICON = os.path.join(PROJECT, "家庭银行.ico")
DESKTOP = os.path.join(os.environ["USERPROFILE"], "Desktop")
LNK = os.path.join(DESKTOP, "家庭银行.lnk")

assert os.path.exists(TARGET), "electron.exe 不存在: " + TARGET
assert os.path.exists(ICON), "图标不存在: " + ICON
assert os.path.isdir(DESKTOP), "桌面目录不存在: " + DESKTOP

pylnk3.for_file(
    TARGET, LNK,
    arguments='"' + PROJECT + '"',
    work_dir=PROJECT,
    icon_file=ICON,
    description="家庭银行系统 — 双击启动",
)

# 回读校验
sc = pylnk3.parse(LNK)
assert sc.path.lower() == TARGET.lower(), "目标程序不符"
assert sc.arguments == '"' + PROJECT + '"', "启动参数不符"
assert sc.icon.lower() == ICON.lower(), "图标不符"
print("created:", LNK, os.path.getsize(LNK), "bytes")
print("target: ", sc.path)
print("args:   ", sc.arguments)
print("icon:   ", sc.icon)
print("verified: OK")
