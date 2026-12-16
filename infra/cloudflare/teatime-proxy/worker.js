export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);

    // Force HTTPS for every plain-HTTP request.
    if (incomingUrl.protocol === "http:") {
      incomingUrl.protocol = "https:";
      incomingUrl.port = "";
      return Response.redirect(incomingUrl.toString(), 301);
    }

    const upstreamUrl = new URL(request.url);
    upstreamUrl.protocol = "https:";
    upstreamUrl.hostname = env.ORIGIN_HOST;
    upstreamUrl.port = "";

    const headers = new Headers(request.headers);
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.set("x-forwarded-proto", "https");

    // Shared secret proving the request came through this Worker; Caddy rejects
    // direct hits on the origin that lack it. Never trust a client-supplied value.
    headers.delete("x-teatime-origin-auth");
    if (env.ORIGIN_AUTH_SECRET) {
      headers.set("x-teatime-origin-auth", env.ORIGIN_AUTH_SECRET);
    }

    return fetch(new Request(upstreamUrl, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual"
    }));
  }
};
