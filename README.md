# LAN Drive

Centralized, password-protected file server and PWA for accessing your Windows laptop drives over LAN or remotely via a persistent `zrok2` HTTPS tunnel.

## One-Line Host Setup (Windows)

Run in PowerShell on any Windows laptop (even a brand-new one):

```powershell
irm https://raw.githubusercontent.com/fersonull/lan-drive/main/scripts/install.ps1 | iex
```

This automatically:
1. Installs missing prerequisites (**Git**, **Node.js LTS**, **`zrok2`**)
2. Guides `zrok2 enable` if not yet enabled
3. Installs dependencies, picks a free port, sets default password (`aquickbrownfox`, editable remotely in Host Settings)
4. Reserves/overrides your persistent `zrok2` name (`<hostname>-drive`)
5. Configures a Private-network Windows Firewall rule, silent auto-start on login/restart, Desktop shortcut, and global `lan-drive` CLI

## Global CLI Commands

```powershell
lan-drive status
lan-drive start
lan-drive stop
lan-drive restart
lan-drive logs --tail 50
lan-drive password <new-password>
lan-drive name <display-name>
lan-drive update
lan-drive uninstall
```

## Vercel Online Hub

Deploy the static PWA directly to Vercel (`vercel.json` is pre-configured to serve `public/`):

```powershell
npx vercel --prod
```
