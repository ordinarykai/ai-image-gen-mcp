// Pillow-encoded 1×1 images. Decoding fixed bytes keeps fixtures reproducible
// without an image encoder in the test runtime.
const FIXTURES = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSlsFAAHgATONopnaAAAAAElFTkSuQmCC',
  'png-alpha':
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQSluVAAADcwGTcejtNQAAAABJRU5ErkJggg==',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AFf/Z',
  webp: 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQs4pUtf+BiOh/AAA=',
}

type ImageFixtureFormat = keyof typeof FIXTURES

/** Return fresh bytes for a valid image. The RGBA fixture has a partially transparent pixel. */
export function imageFixture(format: ImageFixtureFormat): Buffer {
  return Buffer.from(FIXTURES[format], 'base64')
}

/** Keep the format signature but end the image before its container is complete. */
export function truncatedImageFixture(format: ImageFixtureFormat): Buffer {
  const bytes = imageFixture(format)
  return bytes.subarray(0, Math.floor(bytes.length / 2))
}
