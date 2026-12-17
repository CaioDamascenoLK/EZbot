# EZbot

Roda teus bots (Discord e afins) em **Node.js** ou **Python** direto do PC, 24h, religando sozinho se cair. Faz parte da família **EZ**, junto com o [EZmysql](https://github.com/CaioDamascenoLK/EZmysql) e o [EZhost](https://github.com/CaioDamascenoLK/EZhost).

## O que ele faz

- **Escolhe a pasta e pronto**: ele descobre se o bot é Node ou Python e qual é o arquivo principal
- **Instala as dependências sozinho**: `npm install` ou `pip install -r requirements.txt` antes de ligar, e de novo se o arquivo mudar. No Python, cada bot tem as dependências dele numa pasta separada, sem bagunçar nada
- **Node e Python sem instalar nada**: no Windows ele baixa versões portáteis e guarda dentro do app
- **Religa sozinho se cair**, esperando 1s, 2s, 4s, 8s... Se cair 5 vezes em 1 minuto, ele para e te avisa (com notificação do Windows), pra não ficar num loop infinito
- **Fica na bandeja**: fechar a janela não desliga os bots. Dá pra abrir junto com o Windows e ligar os bots marcados sozinho
- **Logs ao vivo**, com os erros em vermelho

## Segurança

- **Cofre de segredos**: tokens e senhas ficam fora da pasta do bot, criptografados com a chave do teu usuário do Windows (DPAPI), e chegam no código como variável de ambiente
- Se achar um `.env` na pasta, oferece importar pro cofre
- Se a pasta for um repositório git e o `.env` não estiver no `.gitignore`, ele avisa em vermelho e protege com um clique

## No teu código

```js
// Node
client.login(process.env.DISCORD_TOKEN);
```

```python
# Python
client.run(os.environ["DISCORD_TOKEN"])
```

## Rodando

```bash
npm install
npm start
```

## Testes

```bash
npm test
```

Sobe bots de verdade: um Node que precisa de pacote do npm, um Python que precisa de pacote do pip, e um que cai sem parar, e confere o cofre, o `.env` e o religar.

## Lançar versão nova

É só mudar o `version` no `package.json` e dar push no `main`. O robô testa e, se for versão nova, gera o `EZbot-Setup-x.y.z.exe` e publica sozinho.
