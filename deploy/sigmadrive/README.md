# SIGMA DRIVE Directus Sample

`www.sigmadrive.net` is a read-only sample website backed by the existing CC1 Directus 12.4.1 instance. `sd_pages` holds the home-page text; `sd_features` holds the repeated cards. Directus is used for editing. The public site does not embed its Studio.

Run `bash deploy/sigmadrive/setup-directus.sh` from this repository to create the two collections and initial records. The script reads the existing Directus administrator credentials from the CC1 Kubernetes Secret without displaying or storing their values. It does not overwrite edited content on later runs.

Directus 12.4.1 without a valid license rejects creation of anonymous collection permission rules (`custom_permission_rules_enabled` / `RESOURCE_RESTRICTED`). Do not expose administrator credentials or draft records to work around that restriction. Instead, `setup-readonly-db.sh` provisions a dedicated database login that can select only from two views. Those views return published records and only the fields shown on the public page. The website server serves a fixed read-only API (Application Programming Interface) from those views; it cannot write to Directus or query its private tables. Run `bash deploy/sigmadrive/setup-readonly-db.sh`, then deploy:

```sh
docker buildx build --platform linux/arm64 --tag docker.io/library/sigmadrive-demo:20261003b --load deploy/sigmadrive
docker save docker.io/library/sigmadrive-demo:20261003b | ssh cc1-k3s 'sudo k3s ctr images import - >/dev/null'
kubectl kustomize deploy/sigmadrive | deploy/rcc/kubectl-cc1 apply -f -
deploy/rcc/kubectl-cc1 -n sigmadrive rollout status deployment/sigmadrive-site
```

To try the content workflow, open RCC → Directus → Data and Content Management. Edit the `home` item in `sd_pages`, or change a card in `sd_features`; save it as `published`, then refresh `https://www.sigmadrive.net/`. Set a record to `draft` to remove it from the public response. This site is a demonstration, not actual SIGMA DRIVE business content.

The `www` hostname must resolve to CC1's public IP and the Traefik Let's Encrypt resolver must issue its certificate. The apex `sigmadrive.net` requires a separate DNS A record and ingress rule; do not add it to the certificate host list until the DNS record is live. The sample has no backup beyond the existing Directus PostgreSQL volume; it is not a production content recovery plan.
