@echo off
chcp 65001 >nul
setlocal
set "INKSCENE_ROOT=%~dp0"
set "INKSCENE_SETUP=%INKSCENE_ROOT%scripts\portrait-matting\setup.ps1"
if not exist "%INKSCENE_SETUP%" (
  echo 未找到本地抠像准备脚本：%INKSCENE_SETUP%
  if not defined INKSCENE_NO_PAUSE pause
  exit /b 1
)
echo 2VN - 本地 CPU 抠像环境准备
echo 仅安装到项目 .runtime\portrait-matting，不影响系统 Python 或 ComfyUI。
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%INKSCENE_SETUP%"
if errorlevel 1 (
  echo.
  echo 准备失败：请查看上方错误与 .runtime\portrait-matting\setup.log。
  if not defined INKSCENE_NO_PAUSE pause
  exit /b 1
)
echo.
echo 准备完成：角色立绘生成与“优化已有立绘”将使用本地抠像。
if not defined INKSCENE_NO_PAUSE pause
exit /b 0
