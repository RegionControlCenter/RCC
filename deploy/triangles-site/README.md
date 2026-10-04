# TRIANGLES Temporary Website

`triangles.co.kr` and `www.triangles.co.kr` serve the same static construction page from the `triangles-site` namespace. It is independent of Directus; the grant application and a later CMS integration are separate tasks.

The logo markup is copied from `public/brand/triangles-logo.svg`, verified against the official `https://logos.opl.io.kr/logo/triangles-brand-kit` asset. The copy differs only by a trailing newline. The page has no form, tracking scripts, or external runtime dependencies.

Build and deploy on CC1:

```sh
docker buildx build --platform linux/arm64 --tag docker.io/library/triangles-coming-soon:20261003d --load deploy/triangles-site
docker save docker.io/library/triangles-coming-soon:20261003d | ssh cc1-k3s 'sudo k3s ctr images import - >/dev/null'
kubectl kustomize deploy/triangles-site | deploy/rcc/kubectl-cc1 apply -f -
deploy/rcc/kubectl-cc1 -n triangles-site rollout status deployment/triangles-site
```

Both hostnames need A records pointing to the CC1 public address. Traefik's `letsencrypt` resolver issues the TLS certificate after the ingress becomes reachable.
