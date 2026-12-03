import { defineRailway, github, project, service, volume } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "avails-web";
export default defineRailway(() => {
  const availsWeb = service("avails-web", {
    source: github("Citizen-Infra/avails", { branch: "main", checkSuites: false }),
    build: {
      buildCommand: "cd client && npm install --include=dev && npm run build && cd ../server && npm install",
      buildEnvironment: "V3",
      builder: "NIXPACKS",
      watchPatterns: [
        "client/src/**",
        "client/package.json",
        "client/package-lock.json",
        "client/vite.config.js",
        "client/index.html",
        "server/src/**",
        "server/package.json",
        "server/package-lock.json",
        "lexicons/**",
        ".railwayignore",
        "railway.json",
      ],
    },
    start: "cd server && node src/index.js",
    deploy: {
      healthcheckPath: "/api/health",
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 10,
    },
    volumeMounts: {
      "/data": volume("avails-web-volume", {
        region: "europe-west4-drams3a",
        sizeMB: 5000,
      }),
    },
    replicas: { "europe-west4-drams3a": 1 },
    domains: ["avails.citizeninfra.org", "avails.zhgnv.com"],
    networking: { privateNetworkEndpoint: "web" },
  });

  return project("Avails", {
    variables: { managed: false },
    resources: [availsWeb],
  });
});
