@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if errorlevel 1 goto startup_failed

rem 每次启动使用独立日志；旧的固定 logs\startup.log 被占用时不再阻断启动。
set "INKSCENE_LOGDIR=%~dp0logs"
if not exist "%INKSCENE_LOGDIR%" mkdir "%INKSCENE_LOGDIR%" >nul 2>&1
if not exist "%INKSCENE_LOGDIR%" goto log_failed
set "INKSCENE_LOG="
set "INKSCENE_STAMP=%TIME%"
set "INKSCENE_STAMP=%INKSCENE_STAMP::=%"
set "INKSCENE_STAMP=%INKSCENE_STAMP:.=%"
set "INKSCENE_STAMP=%INKSCENE_STAMP:,=%"
set "INKSCENE_STAMP=%INKSCENE_STAMP: =0%"
set /a INKSCENE_LOG_TRY=0
:choose_log
set /a INKSCENE_LOG_TRY+=1 >nul
set "INKSCENE_LOG=%INKSCENE_LOGDIR%\startup-%INKSCENE_STAMP%-%RANDOM%-%RANDOM%.log"
if exist "%INKSCENE_LOG%" if %INKSCENE_LOG_TRY% LSS 20 goto choose_log
if exist "%INKSCENE_LOG%" goto log_failed
>> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 启动器开始
if not exist "%INKSCENE_LOG%" goto log_failed
for %%A in ("%INKSCENE_LOG%") do if %%~zA EQU 0 goto log_failed
rem 仅扫描 release/win-unpacked 及 release/*/win-unpacked，同时间优先标准包。
set "INKSCENE_EXE="
set "INKSCENE_RELEASE=%~dp0release"
set "INKSCENE_APP=2VN.exe"
if exist "%INKSCENE_RELEASE%\" (
  for /f "usebackq delims=" %%I in (`powershell.exe -NoLogo -NoProfile -NonInteractive -Command "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $root=$env:INKSCENE_RELEASE; $dirs=@($root)+[IO.Directory]::GetDirectories($root); $latest=-1; foreach($dir in $dirs){ $app=[IO.Path]::Combine($dir,'win-unpacked',$env:INKSCENE_APP); $asar=[IO.FileInfo]::new([IO.Path]::Combine($dir,'win-unpacked','resources','app.asar')); if($asar.Exists -and [IO.File]::Exists($app) -and $asar.LastWriteTimeUtc.Ticks -gt $latest){ $latest=$asar.LastWriteTimeUtc.Ticks; $chosen=$app } }; if($chosen){ $chosen }"`) do set "INKSCENE_EXE=%%I"
)
cmd /d /c exit 0
>> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 选择运行包: "%INKSCENE_EXE%"
if defined INKSCENE_EXE if exist "%INKSCENE_EXE%" (
  >> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 启动步骤：启动打包程序
  start "" "%INKSCENE_EXE%" >> "%INKSCENE_LOG%" 2>&1
  if errorlevel 1 (
    >> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 失败：启动打包程序失败
    goto startup_failed
  )
  exit /b 0
)
if not exist "%~dp0node_modules\electron\package.json" (
  >> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 失败：未找到运行依赖
  echo 未找到运行依赖，请保留完整的 release\win-unpacked 目录，或按 README.md 安装开发依赖。
  goto startup_failed
)
if not exist "%~dp0dist\index.html" goto build_source
if not exist "%~dp0dist-electron\main.js" goto build_source
if not exist "%~dp0dist-electron\preload.cjs" goto build_source
goto run_source
:build_source
>> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 启动步骤：构建源码
call npm run build >> "%INKSCENE_LOG%" 2>&1
if errorlevel 1 goto startup_failed
:run_source
>> "%INKSCENE_LOG%" echo [%DATE% %TIME%] 启动步骤：运行源码
call npm start >> "%INKSCENE_LOG%" 2>&1
if errorlevel 1 goto startup_failed
exit /b 0
:log_failed
echo.
echo 2VN 启动失败：无法创建本次启动日志。
if defined INKSCENE_LOG (
  echo 尝试写入的日志：%INKSCENE_LOG%
) else (
  echo 日志目录：%INKSCENE_LOGDIR%
)
echo 请确认 logs 目录存在且可写，并且 logs 不是只读文件。
pause
exit /b 1
:startup_failed
echo.
if defined INKSCENE_LOG (
  echo 2VN 启动失败。本次启动日志：%INKSCENE_LOG%
) else (
  echo 2VN 启动失败。
)
echo 请查看该日志获取详情；此窗口会保留以便查看错误。
pause
exit /b 1
