const MASK = "***";

/** Removes the user name and password from the authority of a URL. */
function stripUserInfo(url: string): string {
  const match = /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/?#]*)@/i.exec(url);
  if (!match) {
    return url;
  }
  const end = match[0].length;
  return url.slice(0, end - (match[1]?.length ?? 0) - 1) + url.slice(end);
}

function decodeName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

/**
 * Masks the values of sensitive query parameters and removes credentials.
 * The path, the other parameters and their order stay as they were.
 */
export function sanitizeUrl(
  raw: string,
  isSensitiveName: (name: string) => boolean,
): string {
  const url = stripUserInfo(raw);
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  if (queryAt < 0) {
    return url;
  }
  const query = beforeHash
    .slice(queryAt + 1)
    .replace(/([^&;=]+)=[^&;]*/g, (part: string, name: string) =>
      isSensitiveName(decodeName(name)) ? `${name}=${MASK}` : part,
    );
  return (
    beforeHash.slice(0, queryAt + 1) +
    query +
    (hashAt < 0 ? "" : url.slice(hashAt))
  );
}
