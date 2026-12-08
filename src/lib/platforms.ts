const groups = [
  { id: "aliyun", name: "阿里云", logo: "aliyun-bailian", products: ["aliyun-bailian", "qoder-cn"] },
  { id: "tencent-cloud", name: "腾讯云", logo: "tencent-tokenhub", products: ["tencent-tokenhub", "tencent-tmt", "tencent-asr", "tencent-tts"] },
  { id: "volcengine", name: "火山引擎", logo: "volc-ark", products: ["volc-ark"] },
  { id: "iflytek", name: "科大讯飞", logo: "xfyun-spark", products: ["xfyun-spark"] },
];

export function brandFor(product: { platform_id: string; platform_name: string }) {
  return groups.find((brand) => brand.products.includes(product.platform_id)) ??
    { id: product.platform_id, name: product.platform_name, logo: product.platform_id };
}
