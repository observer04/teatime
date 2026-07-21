export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);
    const upstreamUrl = new URL(request.url);

    upstreamUrl.protocol = "https:";
    upstreamUrl.hostname = env.ORIGIN_HOST;
    upstreamUrl.port = "";

    const headers = new Headers(request.headers);
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.set("x-forwarded-proto", "https");

    return fetch(new Request(upstreamUrl, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual"
    }));
  }
};
