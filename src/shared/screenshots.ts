export function screenshotRefs(source:object):{screenshots?:string[]}{
  if(!('screenshots' in source)||!Array.isArray(source.screenshots))return {};
  const screenshots=source.screenshots.filter((s):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)).slice(0,12);
  return screenshots.length?{screenshots}:{};
}
