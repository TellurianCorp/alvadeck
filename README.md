# AlvaDeck

Plugin oficial do **Decky Loader** que integra o **Alvanista** diretamente ao Gaming Mode do **Steam Deck**.

## Funcionalidades

- **Login via QR Code / Device Code**: escaneie o QR no celular ou abra `https://www.alvanista.com/deck-auth` e confirme o código de 8 caracteres sem precisar digitar senha no teclado virtual (com fallback para código de handoff, token de sessão ou login direto em dev).
- **Jogando Agora & Presença ao Vivo**: detecta o jogo aberto no Steam Deck, vincula ao catálogo do Alvanista (`synced-games` + busca/mapeamento manual), atualiza presença ao vivo (`PUT /api/v1/activity/status` com `platform: "Steam Deck"`) e sincroniza automaticamente o histórico de jogo (`POST /api/v1/gamers/:id/history/upsert`, respeitando a Regra #16 — nunca altera posse/coleção).
- **Check-in Rápido & Micro-reviews**: publique check-ins (`playing`, `played`, `finished`, `replaying`, `dropped`, comentário e flag de spoiler) e micro-reviews com nota geral direto do Quick Access Menu.
- **Screenshots do Steam Deck**: lê as capturas locais do Steam (`userdata/<uid>/760/remote/<appid>/screenshots/`) e envia para o **Gamelog** do jogo (com opção de compartilhar na timeline) ou direto para a **Timeline** (`/uploads/image` + `/timeline`), com controle de visibilidade (`Público`, `Gamers`, `Privado`).
- **Biblioteca & Sync**: dispara sincronização Steam + conquistas (`/platforms/sync` e `/achievements/sync-steam`), exibe estatísticas reais do histórico e permite atualizar status rapidamente.
- **Cloud Save & RetroArch (Modo Híbrido)**: exibe quota de armazenamento, lista e revoga dispositivos Cloud Save (`/api/v1/me/save-devices`) e pareia o **RetroArch / EmuDeck** com um clique via WebDAV (criando backup automático do `retroarch.cfg`).
- **Social no Deck**: feed da home (com curtidas reais via `/likes/status`), lista de **Gamers** online/conectados e central de notificações com contador de não lidas.
- **i18n**: Português (`pt`) e Inglês (`en`).

## Desenvolvimento

### Requisitos

- Node.js 20+ e `pnpm`
- Python 3.11+

### Comandos

```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm test:py
pnpm build
```

O build gera o bundle do frontend em `dist/index.js`, pronto para o Decky Loader carregar junto com `plugin.json`, `package.json`, `main.py` e `py_modules/`.

### Deploy manual no Steam Deck (via SSH)

No Steam Deck (com Decky Loader instalado e SSH habilitado), copie os arquivos `plugin.json`, `package.json`, `main.py`, `dist/` e `py_modules/` para `~/homebrew/plugins/alvadeck` e reinicie o serviço `plugin_loader`:

```powershell
ssh deck@steamdeck.local "mkdir -p ~/homebrew/plugins/alvadeck"
scp -r plugin.json package.json main.py dist py_modules deck@steamdeck.local:~/homebrew/plugins/alvadeck/
ssh deck@steamdeck.local "sudo systemctl restart plugin_loader.service"
```
