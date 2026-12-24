# Agent 小屋的安裝程式。在 PowerShell 貼這一行就會執行：
#   irm https://raw.githubusercontent.com/xiaorongwei/agent-cabin/main/install.ps1 | iex
# 全部包在 & { } 裡：沒下載完整就不會執行，中途停下來也不會關掉你的終端機。
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'  # Windows PowerShell 顯示進度條時，下載會變很慢
  $zipUrl = 'https://github.com/xiaorongwei/agent-cabin/archive/refs/heads/main.zip'
  $folder = Join-Path $env:USERPROFILE 'agent-cabin'
  $desktop = [Environment]::GetFolderPath('Desktop')

  function Get-NodeMajor {
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($node -and "$(& $node.Source --version)" -match '^v(\d+)') { [int]$Matches[1] } else { 0 }
  }
  function Test-Cabin {
    try { (Invoke-RestMethod 'http://127.0.0.1:4777/health' -TimeoutSec 2).app -eq 'agent-cabin' } catch { $false }
  }

  # 先檢查，有問題就什麼都不動
  if (Test-Cabin) {
    Write-Host '小屋正在執行。請在右下角的小屋圖示按右鍵，選「結束小屋」，再貼一次指令。' -ForegroundColor Yellow
    return
  }
  if (Test-Path -LiteralPath $folder) {
    if ((Test-Path -LiteralPath "$folder\.git") -or -not (Test-Path -LiteralPath "$folder\src\launch.mjs")) {
      Write-Host "$folder 已經有別的東西，所以先不安裝。請把它改名或移走，再貼一次指令。" -ForegroundColor Yellow
      return
    }
  }

  $needNode = (Get-NodeMajor) -lt 22
  Write-Host ''
  Write-Host 'Agent 小屋會做這些事：' -ForegroundColor Cyan
  if ($needNode) { Write-Host '  - 安裝 Node.js（小屋需要它才能執行）' }
  Write-Host "  - 下載小屋到 $folder"
  Write-Host '  - 在 Claude 和 Codex 的設定加上小屋的通知，改之前會先備份'
  Write-Host '  - 在桌面放「Agent 小屋」捷徑，然後打開小屋'
  if ((Read-Host '要繼續嗎？輸入 Y 繼續，其他任何鍵取消') -notmatch '^\s*[yY]') { Write-Host '已取消，什麼都沒改。'; return }

  if ($needNode) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      Write-Host '這台電腦沒辦法自動安裝 Node.js。請到 https://nodejs.org/ 安裝，再貼一次指令。' -ForegroundColor Yellow
      return
    }
    Write-Host '正在安裝 Node.js，Windows 可能會問你是否允許…'
    winget install --id OpenJS.NodeJS.LTS --exact --source winget | Out-Host
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if ((Get-NodeMajor) -lt 22) {
      Write-Host 'Node.js 還沒裝好。請到 https://nodejs.org/ 安裝，重開終端機後再貼一次指令。' -ForegroundColor Yellow
      return
    }
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) "agent-cabin-$([Guid]::NewGuid().ToString('N'))"
  $encoding = [Console]::OutputEncoding
  try {
    [Console]::OutputEncoding = [Text.Encoding]::UTF8  # 不然 Node.js 說的中文會變亂碼
    Write-Host '正在下載…'
    [void](New-Item -ItemType Directory $work)
    Invoke-WebRequest $zipUrl -OutFile "$work\cabin.zip" -UseBasicParsing
    Add-Type -AssemblyName System.IO.Compression.FileSystem  # Expand-Archive 在 Windows 預設設定下會被擋
    [IO.Compression.ZipFile]::ExtractToDirectory("$work\cabin.zip", "$work\files")
    $new = (Get-ChildItem "$work\files" -Directory | Select-Object -First 1).FullName
    if (-not (Test-Path -LiteralPath "$new\src\launch.mjs")) { throw '下載的內容不完整。' }
    [void](New-Item -ItemType Directory -Force $folder)
    Copy-Item "$new\*" $folder -Recurse -Force

    Write-Host '正在加上通知…'
    node "$folder\src\setup.mjs" install | ForEach-Object { Write-Host "  $_" }
    if ($LASTEXITCODE) { throw 'Claude 或 Codex 的設定沒有加成功。' }

    $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'Agent 小屋.lnk'))
    $link.TargetPath = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $link.Arguments = "`"$folder\src\launch.mjs`""
    $link.WorkingDirectory = $folder
    $link.IconLocation = "$folder\public\icon.ico"
    $link.WindowStyle = 7
    $link.Save()

    node "$folder\src\launch.mjs"
    Write-Host ''
    Write-Host '裝好了！之後點兩下桌面的「Agent 小屋」就能打開。' -ForegroundColor Green
    Write-Host '想要開機自動執行：在右下角的小屋圖示按右鍵，勾選「開機時自動執行」。'
  } catch {
    Write-Host "沒有裝成功：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '可以再貼一次指令試試看。'
  } finally {
    [Console]::OutputEncoding = $encoding
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
  }
}
