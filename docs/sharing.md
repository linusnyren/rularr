# Sharing libraries with friends

Several households with their own Rularr can share libraries with each other. Your friends see what you choose
to share – next to their own library, in search and as a row on the home page – and play it like anything else,
with AirPlay, subtitles and automatic quality.

## Getting started

1. **⚙︎ Settings → Sharing** – give your server a name your friends will recognise.
2. **Invite a friend** – pick the libraries to share and create an invite. Send the code (it starts with
   `rularr1:`) any way you like; it works once and expires after 7 days.
3. Your friend pastes it under **Settings → Sharing → Join a friend's sharing** in their Rularr.
4. To share the other way too, your friend ticks their libraries under **Friends → You share with …** and saves –
   no second invite needed.

You can change what you share with each friend, or remove a friend, at any time. Removing a friend also deletes the
accounts their people had on your server.

## What your friends can do

- Browse, search and play the libraries you shared – nothing else. Each person on your friend's server gets their
  own hidden Jellyfin account on yours, restricted to those libraries, with their own *continue watching* and
  *watched* marks.
- They can't see your other libraries, your users, your settings, your downloads or your requests.
- *May transcode* (on by default) lets your server lower the quality when their connection can't keep up. Turn it
  off to only ever send the original file.

## How the connection works

Your friend's Rularr connects to yours over the internet, so **your server must be reachable from outside** on its
port (8585 by default):

| Situation | What happens |
|---|---|
| Your router supports **UPnP** or **NAT-PMP** (most do) | Rularr opens the port itself once you've created an invite, and renews it. Nothing to do. |
| Automatic port opening is off or unsupported | *Settings → Sharing* shows which port to forward to which computer – do that once in your router. |
| You already have a domain (`PUBLIC_HOST`) | Rularr uses it and assumes the port is forwarded. |
| Your provider uses **CGNAT** (shared public address – common on mobile broadband) | Nobody can reach you, so you can't *share* – but you can still *watch* what friends share with you. Ask your provider for a public IP address. |

You don't need a domain or a certificate. Each Rularr creates its own certificate, and the invite contains its
fingerprint: your friend's server checks it on first contact and from then on only accepts exactly that
certificate (*pinning*). All traffic is encrypted, and nobody in between can read or change it. If your public IP
address changes, Rularr tells your friends' servers the new one by itself.

Video goes **your Jellyfin → your Rularr → your friend's Rularr → their device**. Their phone, TV or AirPlay only
ever talks to their own Rularr. The quality they get depends on your *upload* speed: a 4K remux needs 60–80 Mbit/s,
1080p 10–20 Mbit/s – *Auto* quality steps down by itself when needed.

## Behind CGNAT, a VPN or a tunnel

Sharing needs one of the two servers to be reachable by the other. When the router can't open a port (CGNAT, a
mobile connection, a VPN that carries all traffic), use one of these – Rularr tries every address it knows, in order:

| Setup | What to do |
|---|---|
| **NetBird, Tailscale, ZeroTier or WireGuard** – both servers on the same private network | Nothing: Rularr finds its addresses on the VPN (`wt0`, `tailscale0`, `zt…`, `wg…`) and puts them in invites. The connection is checked with the server's own certificate as usual. |
| **Cloudflare Tunnel** or another tunnel/reverse proxy with a real certificate (Caddy, nginx with Let's Encrypt) | Point it at Rularr's port and add its address under **Settings → General → Own addresses for sharing**, e.g. `https://rularr.example.com`. The tunnel shows its own certificate, so for that address Rularr checks the certificate the usual way and the server behind it by the certificate it reports (it must match the invite). The tunnel may pass requests on as plain http; Rularr accepts that from a proxy on the same machine or home network that says the original was https (`X-Forwarded-Proto: https`). |
| **Several addresses** | Comma separated in the same setting, e.g. `https://rularr.example.com, https://100.64.0.5:8585`. |

Friends get new addresses automatically (servers tell each other when theirs change). Cloudflare's terms restrict
using its network for large amounts of video – check them before you stream through a Cloudflare Tunnel; a VPN mesh
like NetBird or Tailscale has no such limit.

## Settings

| Variable | Default | Notes |
|---|---|---|
| `SHARING_UPNP` | `true` | Open the port in the router automatically (UPnP or NAT-PMP) when sharing is in use and no domain is set |
| `SHARING_PORT` | Rularr's port | The external port, if your router forwards a different one to Rularr |
| `SHARING_URL` | – | Your own address for sharing, e.g. `https://media.example.com:8585`, put first in invites |

Automatic port opening and finding the router need **host networking** – the installer sets that up on Linux.
On Docker Desktop (Windows/macOS) forward the port by hand.

## Technical details

- Identity and certificate: `/data/fed/` (`state.json` holds friends, invites and the accounts created for them –
  keep it private).
- Server-to-server API under `/fed/v1/` – only over TLS, authenticated with a per-friend token; only an allow-list
  of Jellyfin paths (items, images, playback, progress) is passed on, as the restricted user.
- Invites are single-use, expire after 7 days and only their hash is stored.
