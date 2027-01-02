# Four Online Souls — Local Installation

This guide runs the game server and the Astro front end from three sibling repositories:

```text
foursouls/
├── four-souls-game/
├── front-astro/
└── data/
```

## Prerequisites

Install Git, Bun, and Node.js 24.15.0 or newer.

macOS:

```sh
brew install git oven-sh/bun/bun nvm
nvm install 24.15.0
nvm use 24.15.0
```

Linux or Windows (WSL):

```sh
sudo apt install git unzip curl   # the Bun installer needs unzip
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
exec $SHELL                       # reload the shell so bun and nvm are on PATH
nvm install 24
nvm alias default 24
```

On Windows, run every command in this guide from WSL; Bun and Node are installed in WSL, not in Windows.

## Clone the repositories

Cloning uses SSH, so your GitHub SSH key must be loaded. If the key file has a custom name (not `id_ed25519` or `id_rsa`), add it to `~/.ssh/config`:

```text
Host github.com
    HostName github.com
    User git
    IdentityFile ~/.ssh/<your-key-file>
    IdentitiesOnly yes
```

Check with `ssh -T git@github.com`; it should greet you by your GitHub username.

From the parent directory, clone the three repositories as siblings:

```sh
mkdir -p ~/Documents/foursouls
cd ~/Documents/foursouls
git clone git@github.com:TS-Four-Souls/game.git four-souls-game
git clone git@github.com:TS-Four-Souls/front-astro.git front-astro
git clone git@github.com:TS-Four-Souls/data.git data
```

## Install dependencies

```sh
cd ~/Documents/foursouls/four-souls-game
bun install

cd ../front-astro
bun install

cd ../data
bun install
```

## Link the data repository

The game server and the front end read cards, translations, and images from the `data` repository through links. All link paths are ignored by Git.

```sh
cd ~/Documents/foursouls

# Card definitions and translations for the game server
mkdir -p four-souls-game/data
ln -s ../../data/json four-souls-game/data/cards
ln -s ../../data/translations four-souls-game/data/translations

# Translations, boxes, and card metadata for the front end
ln -s ../data front-astro/data

# Card images for the front end (served from /images/...)
ln -s ../../data/output/images front-astro/public/images
```

## Generate the card images

The front end loads resized `.webp` card images that are generated from `data/images`:

```sh
cd ~/Documents/foursouls/data
bun run generate:front
```

The script skips images that already exist. If it stops with `ENOMEM`, run it again until it finishes without errors. Use `--force` to regenerate every image.

## Configure the game server

Create `four-souls-game/.env`:

```env
FRONT_API_KEY=replace-with-a-local-dev-key
PORT=3000
HOSTNAME=localhost
```

Optional flags: `USE_REQUIEM=true` enables the unreleased Requiem and Warp Zone sets by default, and `USE_ROOMS=true` enables rooms by default. Tests set the flags they need themselves.

The custom set submissions are rate limited by the sender's address. Behind a proxy on the same machine or a private network (nginx…), the server reads it from the proxy's `X-Real-IP` header, or the last address of `X-Forwarded-For`. Behind a proxy with a public address (a CDN), set `TRUST_PROXY_HEADERS=true`: otherwise every sender has the proxy's address.

## Configure the front end

Create `front-astro/.env` with the same API key:

```env
BASE_URL=http://localhost:3000
SELF_BASE_URL=http://localhost:4321
SERVER_API_KEY=replace-with-a-local-dev-key
ENVIRONMENT=prod
```

`FRONT_API_KEY` and `SERVER_API_KEY` must match. Do not commit either `.env` file.

## Run locally

Start the game server in one terminal:

```sh
cd ~/Documents/foursouls/four-souls-game
bun start
```

Start the front end in a second terminal:

```sh
cd ~/Documents/foursouls/front-astro
bun dev
```

Open <http://localhost:4321> in a browser. The game server listens on port `3000`.

## Check your changes

```sh
cd ~/Documents/foursouls/four-souls-game
bun test        # game rules test suite
bun run ts      # type check
bun run lint

cd ~/Documents/foursouls/front-astro
bun run check   # Astro type check
```

## Optional data tools

The data repository is not required for normal gameplay when generated assets are already present. To validate its data (the localized number-box check is skipped until `bun run generate:number-boxes` has produced its fallback reports):

```sh
cd ~/Documents/foursouls/data
bun check
```

To run its image server:

```sh
cd ~/Documents/foursouls/data
bun serve
```

## Troubleshooting

- **Invalid API key:** ensure both `.env` files use the exact same `FRONT_API_KEY`/`SERVER_API_KEY` value.
- **Connection failure:** confirm the game server is running on port `3000` and `BASE_URL` points to it.
- **Port conflict:** change `PORT` in the game server `.env` and use the same port in the front end's `BASE_URL`.
- **`Permission denied (publickey)` when cloning:** SSH is not using your GitHub key; see the `~/.ssh/config` snippet in [Clone the repositories](#clone-the-repositories).
- **`bun: command not found` after installing:** reload the shell (`exec $SHELL`) or open a new terminal.
- **`Directory not found: .../data/cards` when starting the server:** the `four-souls-game/data/cards` link is missing; see [Link the data repository](#link-the-data-repository).
- **`bun run ts` cannot find `../../data/translations/en.json`:** the `four-souls-game/data/translations` link is missing.
- **`Could not import ../../data/translations/en.json`:** the `front-astro/data` link is missing.
- **Card images missing (404 on `/images/...`):** generate the images, check the `front-astro/public/images` link, then restart `bun dev`. The dev server only picks up new public files on start.
