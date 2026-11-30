@echo off
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0copy-vercel-secrets.ps1"
