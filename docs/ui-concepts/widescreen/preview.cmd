@echo off
cd /d "%~dp0..\..\.."
start "" "node_modules\electron\dist\electron.exe" "docs\ui-concepts\widescreen\preview.cjs"
