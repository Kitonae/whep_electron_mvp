WHEP Electron MVP
==================

Minimal Electron app that connects to a WHEP endpoint and renders the stream.

Quick start
-----------

- Prereqs: Node 18+ recommended.
- Ensure your WHEP server is running at `http://localhost:8000/whep`.

Steps:

1. Install deps:

   npm install

2. Start the app:

   npm start

Usage
-----

- The UI defaults to `http://localhost:8000/whep`. Click Connect to start.
- The app uses non-trickle ICE for simplicity: it gathers all local ICE
  candidates before POSTing the SDP offer to the WHEP endpoint.
- If the server returns a `Location` header for the WHEP resource, the app
  stores it and sends a `DELETE` on disconnect/quit to clean up the session.

Notes
-----

- If your WHEP server requires specific ICE servers, you can extend
  `src/renderer.js` to fetch and parse `Link: rel=ice-server` headers and pass
  them into the `RTCPeerConnection` config.
- Autoplay: the video element is muted to satisfy autoplay policies; if autoplay
  is blocked, interact with the window to start playback.

