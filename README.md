# Immich GeoPic 📍📸

Immich GeoPic is a georeferencing studio for your self-hosted [Immich](https://immich.app/) photo library. It places photos without GPS data on an interactive map by estimating their position from capture time, using geotagged photos and GPX tracks as reference points. You can then review, adjust and save locations to Immich, one photo at a time or in batches.

<img src="https://github.com/finn-freitag/Immich-GeoPic/raw/master/images/1.png" alt="Immich GeoPic map view" />

## Features

**Map and markers**
- 🟢 **Green**: photo has GPS coordinates in Immich.
- 🟠 **Orange**: estimated position, interpolated between the chronologically nearest reference points.
- 🔴 **Red**: coordinates were removed in GeoPic; the photo is shown at its estimated position.
- A route line connects all photos and track points in chronological order.

**Editing locations**
- **Relocate** a photo by clicking on the map, or **accept** its estimated position.
- **Box select** with <kbd>Shift</kbd> + drag, and add or remove single photos with <kbd>Shift</kbd>/<kbd>Ctrl</kbd> + click.
- Batch actions on a selection: accept all estimates, move everything to one point, move while keeping relative positions, or remove coordinates.
- **Selection builder** to filter a selection by map area, time span, camera or status.

**GPX tracks**
- Upload `.gpx` files (or drop them onto the map) or add a GPX **URL** that is re-downloaded on each load, which is useful for live tracking.
- Track points act as reference points for estimating photo positions.
- Correct a track's **time offset** with a live preview, e.g. when the camera clock was off.

**Groups (places)**
- Define named places as a single point or a circular area.
- Assign photos to a group either as a **direct fix** (coordinates written to Immich, with a random spread inside the area) or as an **estimated** position that only GeoPic uses as a reference.

**Timestamps**
- Shift capture times by a fixed amount, sync a set of photos from one reference photo, or set an exact time. Changes are written to Immich.

**Time zones**
- Photo times are resolved with the photo's own time zone, its location, or the time zone of nearby reference points, so photos line up correctly with GPX tracks (which use UTC).
- Configurable fallback time zone and an optional (off by default) correction for cameras whose clock was set to summer time without updating the offset.

**Base maps**
- OpenStreetMap by default, with one-click presets (Esri satellite, OpenTopoMap, CartoDB light/dark, OSM Humanitarian) and support for any custom `{z}/{x}/{y}` tile URL.

## Quick start (Docker Compose)

Add the service to your existing Immich `docker-compose.yml`:

```yaml
services:
  immich-geopic:
    container_name: immich_geopic
    image: ghcr.io/finn-freitag/immich-geopic:latest
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - geopic-data:/app/data   # settings, GPX tracks, groups, sessions
    environment:
      - IMMICH_URL=http://immich-server:2283
      # Optional: set to skip the login screen (single-user mode)
      - IMMICH_API_KEY=

volumes:
  geopic-data:
```

```bash
docker compose up -d
```

Then open [http://localhost:3000](http://localhost:3000).

`latest` is always the newest version. To stay on a fixed version, use its number as the tag instead, e.g. `immich-geopic:1.0.0` (see [Releases](https://github.com/finn-freitag/Immich-GeoPic/releases)).

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `IMMICH_URL` | – | **Required.** Immich server URL. A trailing `/api` is stripped. GeoPic only ever talks to this server (see [Fixed Immich URL](#fixed-immich-url)). |
| `IMMICH_API_KEY` | – | If set, GeoPic runs without a login and acts as the key's owner. Leave empty to let users sign in with their Immich account. See [API key permissions](#api-key-permissions). |
| `GEOPIC_DATA_DIR` | `./data` (`/app/data` in Docker) | Where GeoPic stores its data. |
| `PUID` / `PGID` | `1001` | User and group GeoPic runs as and that own the stored files (Docker only). See [File ownership](#file-ownership-puidpgid). |
| `COOKIE_SECURE` | `false` | Force the `Secure` flag on the session cookie. It is set automatically when GeoPic is reached over HTTPS or via a proxy sending `X-Forwarded-Proto: https`. |

### Authentication modes

1. **API key mode** (`IMMICH_API_KEY` set): no login. Anyone who can reach GeoPic can read and edit the key owner's library, so only use this on a trusted network or behind your own authentication.
2. **Login mode** (`IMMICH_API_KEY` empty): users sign in with their Immich email and password. Sessions last 30 days.

### Fixed Immich URL

GeoPic only talks to the server in `IMMICH_URL`. The login screen has no server URL field, any URL sent by a client is ignored, and the configured URL isn't exposed to the browser. Without `IMMICH_URL`, nobody can sign in and GeoPic shows an error.

This is necessary because GeoPic relies on the Immich server to tell who a user is. Someone who could choose the server could run their own, pretend to be another user and open that user's tracks and groups, or make GeoPic send requests to other hosts on your network (SSRF).

If you change `IMMICH_URL`, everyone has to sign in again, because existing sessions belong to the previous URL.

Only in local development (`npm run dev`) can `IMMICH_URL` be empty. The login screen then has a field for the server URL, so don't expose the development server to other people.

### API key permissions

In Immich, create the key under **Account Settings → API Keys**. You can grant **All** permissions, or restrict the key to the ones GeoPic needs:

| Permission | Used for |
| --- | --- |
| `asset.read` | Searching photos and reading their metadata (time, location, camera) |
| `asset.view` | Loading thumbnails and previews |
| `asset.update` | Saving locations and capture times |
| `user.read` | Showing the key owner's name and email |
| `userProfileImage.read` | Showing the key owner's profile picture (optional) |

### Stored data

Everything lives in the data volume, per user where applicable:

- `settings.json`: base maps and user preferences
- `gpx/<user>/`: uploaded tracks, track metadata and the internal estimated-positions track
- `groups/<user>/`: groups
- `cleared/<user>/`: photos whose coordinates were removed in GeoPic
- `sessions.json`: active login sessions, including Immich access tokens (file mode `0600`)

### File ownership (PUID/PGID)

GeoPic runs as UID/GID `1001` by default, never as root. Named volumes and bind mounts both work without preparation: on startup the container makes the data directory writable for that user if necessary, and takes ownership of GeoPic's own files in it. Other files in the folder are left alone.

To have the files belong to your own user, set `PUID` and `PGID` (find them with `id`):

```yaml
    volumes:
      - ./geopic-data:/app/data
    environment:
      - PUID=1000
      - PGID=1000
```

You can also set a fixed user with `user: "1000:1000"`. The container then never has root rights, so you have to make sure yourself that this user can write to the folder. This is required if you drop all capabilities (`cap_drop: ALL`).

## Good to know

- **Removing coordinates doesn't change Immich.** The Immich API doesn't allow clearing a location, so GeoPic hides the coordinates and treats the photo as unlocated. Immich still has the original GPS data.
- **Custom base maps are shared** between all users of an instance. Only the user who added a map can delete it.
- GeoPic loads images only (no videos) and up to 50,000 assets per time range.

## Local development

Requires Node.js 20 or newer.

```bash
cp .env.example .env   # set IMMICH_URL and, optionally, IMMICH_API_KEY
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Build a production bundle with `npm run build`.
