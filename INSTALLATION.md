# Four Online Souls — Local Installation

This guide runs the game server and the Astro front end from three sibling repositories:

```text
foursouls/
├── four-souls-game/
├── front-astro/
└── data/
```

## Prerequisites

Install Git, Bun, and Node.js 24.15.0 or newer:

```sh
brew install git oven-sh/bun/bun nvm
nvm install 24.15.0
nvm use 24.15.0
```

## Clone the repositories

From the parent directory, clone the three repositories as siblings. Replace the URLs with the repository URLs used by your team:

```sh
mkdir -p ~/Documents/foursouls
cd ~/Documents/foursouls
git clone <GAME_REPOSITORY_URL> four-souls-game
git clone <FRONT_REPOSITORY_URL> front-astro
git clone <DATA_REPOSITORY_URL> data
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

## Configure the game server

Create `four-souls-game/.env`:

```env
FRONT_API_KEY=replace-with-a-local-dev-key
PORT=3000
HOSTNAME=localhost
```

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

## Optional data tools

The data repository is not required for normal gameplay when generated assets are already present. To validate its data:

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
