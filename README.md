# Agent 小屋

一眼看到 Claude Code、Codex 和本地模型（Ollama）在做什麼。做完了或需要你的時候，角色會自己走到桌面上跟你說。

- 每個對話是一個角色：工作中會打電腦，等你審核會舉手，做完會打勾，出錯會冒煙。
- 點角色就跳到那個對話。
- 牆上的板子顯示 Claude 和 Codex 的剩餘量。
- 只在自己的電腦上執行，不收也不儲存對話內容。

## 需要什麼

Windows 11、[Node.js](https://nodejs.org/) 22 以上。不用安裝其他套件。

## 安裝

在這個資料夾執行：

```powershell
npm run install-hooks
```

這會在 `~/.claude/settings.json` 和 `~/.codex/hooks.json` 加上小屋的通知，改之前會先備份。接著打開小屋：

```powershell
npm start
```

Codex 第一次要由你按信任。詳細用法和移除方法在 [使用說明](使用說明.md)。

## 開發

```powershell
npm test
```
