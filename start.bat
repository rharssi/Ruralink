@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe. Installez la version LTS : https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installation des dependances, une seule fois...
  call npm install
  if errorlevel 1 (
    echo Echec de npm install
    pause
    exit /b 1
  )
)

if not exist .env copy .env.example .env >nul

findstr /R /C:"^GEMINI_API_KEY=.." .env >nul
if not errorlevel 1 goto demarrer

echo.
echo Cle Gemini pour l'assistant IA - gratuite : https://aistudio.google.com/apikey
set KEY=
set /p KEY=Collez votre cle puis Entree, ou Entree seul pour passer : 
if not defined KEY goto demarrer
powershell -NoProfile -Command "$t=[IO.File]::ReadAllText('.env') -replace '(?m)^GEMINI_API_KEY=.*','GEMINI_API_KEY=%KEY%'; [IO.File]::WriteAllText('.env',$t,(New-Object Text.UTF8Encoding $false))"

:demarrer
start "" http://localhost:3000
call npm start
pause
