## **_Initial Setup_**

#### if you use GitHub

create a new project using this one as a template.

clone it `git clone <project>` and navigate to the root folder `cd <project>`

add a `.token` file containing your access token to the git repository (allows for git opts to work seamlessly).

run `npm run set-git-auth` to update your repo's git config to include the token

#### If your project has private dependencies or publishes to private npm registries, create an `.npmrc` containing:

```text
@<scope1>:registry=https://<ADDRESS>.com/api/v4/packages/npm/
@<scope2>:registry=https://<ADDRESS>.<DOMAIN>.com/api/v4/packages/npm/
//<ADDRESS>.<DOMAIN>.com/:_authToken=${TOKEN}
//<ADDRESS>.<DOMAIN>.com/api/v4/groups/<GROUP_ID>/packages/npm/:_authToken=${TOKEN}
//<ADDRESS>.<DOMAIN>.com/api/v4/projects/<PROJECT_ID>/packages/npm/:_authToken=${TOKEN}
```

Changing:

- <ADDRESS> to `gitlab` or `github` (or other);
- <DOMAIN> to your domain if any (if you are using plain gitlab or GitHub, remove "<DOMAIN>" and the extra dot);
- <GROUP_ID> to your project's group id (if any). otherwise remove this line
- <PROJECT_ID> to your project's id

### Installation

Run `npm install` (or `npm run do-install` if you have private dependencies and a `.token` file) to install the dependencies:

If this is the first time you are running this command, it will also (according to your choices:

- update this repository's dependencies to their latest version;
- creates the various token files which you can leave empty unless you have private dependencies or publish to private registries
- delete the `postinstall` script from `package.json`;
- try to commit the updated `package.json` and deleted files (having ssh access helps here);

### Scripts

The following npm scripts are available for development (`package.json` is authoritative; `for-fabric/AGENTS.md` summarizes the current set):

- `do-install` - installs root dependencies with `.npmtoken` and installs `deployment/` dependencies;
- `update-scripts`: pulls the GitHub actions, templates, and style configs from the [for-fabric](https://github.com/decaf-ts/for-fabric) repository, overwriting the existing;
- `on-first-run`: runs the initial setup script;
- `set-git-auth` - changes git config to include the token (no longer requires manual auth);
- `postinstall` - runs only on the first installation to trigger the dependency update and self-deletes;
- `flash-forward` - updates all dependencies (use with care);
- `reset` - resets and reinstalls the repository (destructive; use with care);
- `build` - builds the code with `decaf build --dev` (`lib` and `dist`);
- `build:prod` - builds the code in production mode;
- `build:contract` - builds the library, contract image, and simple/on-prem CCAAS definitions through `deployment/`;
- `test` - Jest with coverage using the default config (runs every non-ignored test matched by `testRegex`, including e2e; prefer the explicit scripts below);
- `test:unit` - unit tests under `tests/unit` (no coverage);
- `test:all` - unit tests under `tests/unit` (despite the name, it does not run e2e);
- `test:e2e` - E2E suites under `tests/e2e` against the booted network;
- `test:smoke` - infrastructure smoke E2E only;
- `test:e2e:infra` - builds and boots the lightweight network needed by the E2E suite;
- `test:e2e:coverage` - E2E suites with `jest.e2e.coverage.config.cjs` thresholds and reports under `workdocs/reports/coverage-e2e/`;
- `test:e2e:all` - `test:e2e:infra` then `test:e2e:coverage`;
- `test:infrastructure:up` / `test:infrastructure:down` - lightweight E2E network boot / full teardown;
- `infrastructure:up` / `infrastructure:down` - full shared network (second channel + on-prem contract) boot / teardown;
- `infrastructure:clean` - removes local generated docker-data, infra storage/tmp/sequence, chaincode bundles, and tracker counts;
- `update:contract` - rebuilds library/image and updates deployed `simple-chaincode` across live orgs;
- `test:infrastructure:transactions` / `test:client` - deployment transaction suite / orgb client suite;
- `test:integration` - runs legacy `tests/integration` suites together with `tests/e2e` (requires the booted network);
- `test:circular` - checks for circular dependencies;
- `coverage` - runs unit tests with the default coverage config and writes reports/badges under `workdocs/reports/`;
- `prepare-pr` - lint-fix, production build, unit coverage, and docs;
- `lint` - runs ESLint on the code folder;
- `lint-fix` - auto-fixes ESLint issues;
- `prepare-release` - production build before a tag;
- `release` - triggers a new tag being pushed to master;
- `clean-publish` - cleans `package.json` for publishing;
- `drawings` - compiles DrawIO files in `workdocs/drawings` to PNG under `workdocs/resources` (requires Docker);
- `uml` - compiles PlantUML files in `workdocs/uml` to PNG under `workdocs/resources` (requires Docker);
- `docs` - regenerates `README.md` and the JSDoc/Markdown site under `./docs` via `build-scripts --docs` (no gulpfile); published at [GitHub Pages](https://decaf-ts.github.io/for-fabric);
- `publish-docs` - publishes `./workdocs/confluence` per `./workdocs/confluence/.markdown-confluence.json` using [markdown-confluence](https://markdown-confluence.com/introduction.html);

## Linting

This repo comes with eslint + prettier preconfigured to the default standards.

Please configure your IDE to recognize these files and perform automatic validation and fixes on save:

- Webstorm:
  - eslint recommended setup preconfigured under `.idea/jsLinters/eslint.xml`
  - prettier recommended setup preconfigured under `.idea/prettier.xml`
- VSCode(ium):
  - eslint recommended setup preconfigured under `.vscode/settings.json`
  - prettier recommended setup preconfigured under `.vscode/settings.json`

## Testing

Preconfigured Jest based testing:

- `npm run test:unit` - unit tests under `tests/unit` without coverage;
- `npm run test:all` - unit tests only (`tests/unit`); it does not run e2e;
- `npm run test:e2e` - E2E suites under `tests/e2e` against a booted network;
- `npm run test:e2e:coverage` - same suites with E2E coverage thresholds and reports;
- `npm run test:smoke` - smoke E2E only;
- `npm run test:e2e:infra` - builds and boots the lightweight E2E network;
- `npm run test:e2e:all` - boot network, then E2E coverage gate;
- `npm run test:integration` - legacy `tests/integration` suites plus `tests/e2e`;
- `npm run coverage` - unit tests with coverage using `workdocs/reports/jest.coverage.config.cjs`;
- `npm run test:circular` - circular-dependency check (`dpdm`);
- unit coverage and results become part of exported docs under `workdocs/reports/`;
- the default `jest.config.cjs` ignores `/src/bin`, `/tests/integration2/`, and `/tests/infrastructure/`;
- `jest.e2e.coverage.config.cjs` excludes CLI entrypoints and deployed contract code (`src/contract/**`, `src/contracts/**`) from E2E coverage and enforces global thresholds (statements 80, branches 65, functions 80, lines 80);
- E2E tests need Docker and the network from `deployment/README.md`; `tests/docker-host.ts` handles remote-Docker localhost port forwarding.

## Contracts

Contracts are deployed as CCAAS chaincode against the local Fabric network. The old manual `docker/infrastructure/chaincode` copy-and-`git checkout` workflow is superseded.

### Local workflow

1. Install prerequisites (`npm install`, then `npm run do-install` in `deployment/`).
2. Build and boot:
   - `npm run test:e2e:infra` for the E2E network (`simple-chaincode`, orgb/orgc onboarded), or
   - `npm run infrastructure:up` for the full shared network (second channel and `simple-on-prem-chaincode`).
3. Run contract/client suites:
   - `npm run test:e2e` or `npm run test:e2e:coverage`;
   - `npm run test:infrastructure:transactions` (orga) and `npm run test:client` (orgb);
   - `npm run test:smoke` for the minimal deployed-contract check.
4. After changing contract/library sources while the network is up:
   - `npm run update:contract` rebuilds `lib/cjs` and the contract image, regenerates `META-INF` from `lib/cjs/contract/models`, recreates the contract containers, and installs/approves/commits the new sequence across live orgs (orgb/orgc only when their peers are running). It updates `simple-chaincode` only; `simple-on-prem-chaincode` requires a reboot/on-prem deploy.
5. Reset:
   - `npm run infrastructure:down` tears down orgc/orgb/orga stacks via compose (`down --rmi local -v`) and removes generated local state (`infrastructure:clean`). See `deployment/README.md` for what is removed and what remains (unrelated Docker resources, cached base images, build outputs).

Generated artifacts under `docker/infrastructure/chaincode`, `docker/docker-data`, and `deployment/tests/infrastructure/{storage,tmp,sequence.txt}` are not committed; `npm run infrastructure:clean` removes them.

Contract entry points must import `@decaf-ts/for-fabric/contracts/bootstrap` (or `@decaf-ts/for-fabric/contracts`, which bootstraps automatically) before defining contracts. Event emission is native: contracts emit one deterministic chaincode event per transaction through `FabricEventScope`; do not reintroduce `syntheticEvents` or local event proxies. See `5-HowToUse.md` for the event contract and the channel-wide visibility caveat.

### Debugging flow

The debug entry approach still applies to a CCAAS chaincode container: build the contract with a `--inspect=0.0.0.0:9229` start command, deploy it with the normal infrastructure scripts, then attach your debugger to the contract container address (`docker inspect` the org's `ccaas` container). Breakpoints apply to the code copied into the deployed contract image/package, not a hand-edited chaincode folder.

## Documentation

The repository proposes a [way to generate documentation](./Documentation.md) that while still not ideal, produces very consistent results.

The relevant scripts are:

- `npm run drawings` - generates PNG files from each DrawIO drawing in `workdocs/drawings` and moves them to `workdocs/resources` (requires Docker);
- `npm run uml` - generates PNG files from each PlantUML diagram in `workdocs/uml` and moves them to `workdocs/resources` (requires Docker);
- `npm run docs` - runs `build-scripts --docs`: cleans `./docs`, assembles `README.md` from the `workdocs/Readme.md` include list, compiles JSDoc with the better-docs template (category/component/mermaid plugins and coverage links), and copies Markdown/assets/resources into `./docs`.

Edit `workdocs/*.md` sources (and module `AGENTS.md`/`deployment/README.md` for workflows), then run `npm run docs`; never edit generated `README.md` directly. The produced `docs/` folder contains the resulting documentation.

## Continuous Integration/Deployment

While the implementation for gitlab and GitHub are not perfectly matched, they are perfectly usable.

The template comes with ci/cd for :

- gitlab (with caching for performance):
  - stages:
    - dependencies: Installs dependencies (on `package-lock.json` changes, caches node modules);
    - build: builds the code (on `src/*` changes, caches `lib` and `dist`);
    - test: tests the code (on `src/*`, `test/*` changes, caches `workdocs/{resources, badges, coverage}`);
    - deploy:
      - deploys to package registry on a tag (public|private);
      - deploys docker image to docker registry (private);
      - Deploys the documentation to the repository pages;
- github:
  - jest-test: standard `install -> build -> test` loop;
  - jest-coverage: extracts coverage from the tests;
  - codeql-analysis: Code quality analysis;
  - snyk-scan: Vulnerability scanning
  - pages: builds the documentation and deploys to GitHub pages
  - release-on-tag: issues a release when the tag does not contain `-no-ci` string
  - publish-on-release: publishes to package registry (following the release) when the tag does not contain the `-no-ci` string
  - Requires Variables:
    - CONSECUTIVE_ACTION_TRIGGER: secret to enable actions to trigger other actions;
    - NPM_TOKEN: npm registry token
  - CI Pages Setup:
    - Enable Pages via a GitHub action: ![pages-via-action](../assets/gh-pages-by-action.png)
    - Secure Workflows via GitHub action: ![secure-workflows](../assets/gh-allow-workflows.png)
    - Allow GitHub pages via GitHub action for tags: ![environment-rules](../assets/gh-environment-rules.png)

### Releases

This repository automates releases in the following manner:

- run `npm run release -- <major|minor|patch|version> <message>`:
  - if arguments are missing, you will be prompted for them;
- it will run `npm run prepare-release` npm script;
- it will commit all changes;
- it will push the new tag;

If publishing to a private repo's npm registry, make sure you add to your `package.json`:

```json
{
  "publishConfig": {
    "<SCOPE>:registry": " https://<REGISTRY>/api/v4/projects/<PROJECT_ID>/packages/npm/"
  }
}
```

Where:

- `<SCOPE>` - Is the scope of your package;
- `<REGISTRY>` - your registry host;
- `<PROJECT_ID>` - you project ID number (easy to grab via UI in gitlab or by
  running `$("meta[name=octolytics-dimension-repository_id]").getAttribute('content')` in the repository page in github);

### Publishing

Unless the `-no-ci` flag is passed in the commit message to the `npm run release` command, publishing will be handled
automatically by github/gitlab (triggered by the tag).

When the `-no-ci` flag is passed then you can:

- run `npm run publish`. This command assumes :
  - you have previously run the `npm run release`;
  - you have you publishing properly configured in `npmrc` and `package.json`;
  - The token for any special access required is stored in the `.token` file;

### Repository Structure

```
for-fabric
│
│   .confluence-token               <-- stores confluence access token
│   .dockerignore                   <-- Defines files by docker in the build image
│   .dockeruser                     <-- stores docker registry user
│   .dockertoken                    <-- stores docker registry access token
│   .gitignore                      <-- Defines files ignored to git
│   .gitlab-ci.yml                  <-- CI behaviour for gitlab
│   .npmignore                      <-- Defines files ignored by npm
│   .nmprc                          <-- Defines the Npm registry for this package
│   .nmptoken                       <-- Defines access token for the Npm registry for this package
│   .prettierrc                     <-- style definitions for the project
│   .snyk                           <-- vulnerability scan (via snyk) config
│   .token                          <-- token for dependencies in private registries
│   .eslint.config.js               <-- linting for the project
│   jest.config.cjs                 <-- Unit test Jest configuration
│   jest.e2e.coverage.config.cjs    <-- E2E coverage configuration and thresholds
│   AGENTS.md                       <-- Agent/module entry point (scripts, infra, event pipeline rules)
│   LICENCE.md                      <-- Licence disclamer
│   package.json
│   package-lock.json
│   README.md                       <-- Readme File dynamically compiled from 'workdocs' via the 'docs' npm script
│   tsconfig.json                   <-- Typescript config file
│
└───.github
│   │   ...                         <-- github workflows and templates
│
└───.run
│   │   ...                         <-- IDE run scripts for WebStorm
│
│└───.vscode
│   │   ...                         <-- IDE run scripts and configs for VSCode(ium)
│
└───bin
│   │───tag_release.cjs             <-- Script to help with releases
│   │───template-setup.cjs          <-- Script that runs on first npm install and configures the repo
│   └───update-scripts.cjs          <-- Retrieves the most updated configuration files from the original repository
└───dist
│   │   ...                         <-- Dinamically generated folder containing the bundles for distribution
│
└───docs
│   │   ...                         <-- Dinamically generated folder, containing the compiled documentation for this repository. generated via the 'docs' npm script
│
└───lib
│   |   ...                         <-- Dinamically generated folder containing the compiled code
│
└───src
│   │   ...                         <-- Source code for this repository
│
└───deployment                      <-- Local Fabric network, deployment scripts, and deployment E2E suites (see deployment/README.md)
│
└───tests
│   │───e2e                         <-- E2E suites against the booted Fabric network
│   │───unit                        <-- Unit tests
│   └───integration                 <-- Legacy integration tests
│
└───workdocs                        <-- Folder with all pre-compiled documentation
    │───assets                      <-- Documentation asset folder
    │───confluence                  <-- folder containing specific documentation to be synced with a confluence page
    │───drawings                    <-- Drawio drawings that are converted to the resources folder dynamically
    │───prompts                     <-- Used AI prompts (great for documentation and testing)
    │───reports                     <-- Folder storing generated content (compiled uml, drawio, test reports, etc)
    │   └───coverage                <-- Auto generated coverage results (report ready html)
    │   └───data                    <-- folder used as temp while genrating reports wiht attachements
    │   └───html                    <-- test results (jest-html-reporters) complete test report with attachements
    │   └───junit                   <-- test results (junit xml)
    │   └───jest.coverage.config.cjs <-- jest config collecting unit coverage and exporting test results (extends base config)
    │   └───coverage-e2e            <-- Auto generated E2E coverage reports (text/lcov/json-summary)
    │───resources                   <-- Folder storing generated content (compiled uml, drawio, etc)
    │───tutorials                   <-- Tutorial folder (will show up on tutorial section in generated documentation)
    │───uml                         <-- folder containing puml files to be compiled along with the documentation
    │   ...                         <-- Categorized *.md files that are merged to generate the final readme (via md compile)
    │   jsdocs.json                 <-- jsdoc Documentation generation configuration file
    │   Readme.md                   <-- Entry point to the README.md (will import other referenced md files)
    │   readme-md.json              <-- md Documentation generation configuration file for the README.md file
```

## IDE Integrations

### Visual Studio Code (VSCode)

For an optimal development experience in **VSCode**, we recommend installing the following extensions:

- [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) – Linting made easy and integrated.
- [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) – Code formatting with style.
- [Jest](https://marketplace.visualstudio.com/items?itemName=Orta.vscode-jest) – Smooth integration for running and debugging tests.

We've included a pre-configured `settings.json` that ensures:

- **Linting and formatting** are automatically applied on file save.
- **Jest** works seamlessly with your test suite out of the box.

#### Tasks & Launchers

Common tasks like `build`, `test`, and others are pre-configured as **VSCode Tasks** and **Launch Configurations**.

To access and run them:

- Open the Command Palette (`Cmd/Ctrl + Shift + P`) and select `Tasks: Run Task`.
- Or go to the **Run and Debug** panel, choose a configuration from the dropdown, and press ▶️.

---

### WebStorm

For **WebStorm** users, everything comes integrated right out of the box 🎉  
Common commands for builds, tests, and documentation generation are available in the **Run/Debug configurations** dropdown for quick access and execution via:

- Jest integration:

  - `tests/Unit Tests` - Runs all unit tests (analog to `test:unit`)
  - `tests/Integration Tests` - Runs all integration tests (analog to `test:integration`)
  - `tests/Smoke Tests` - Runs the infrastructure smoke suite (analog to `test:smoke`)
  - `All Tests` - Runs unit tests matched by the default config (analog to `test`)

- Node integration:
  - `repo/docs` - Builds documentation (analog to `docs`)
  - `repo/coverage` - runs `test:unit`, collects coverage, generates test reports (junit, HTML) (analog to `coverage`)
  - `repo/uml` - builds uml into png files (analog to `uml`)
  - `repo/test:circular` - test code for circular dependencies (analog to `test:circular`)
  - `repo/lint-fix` - tries to fix linting issues (analog to `lint-fix`)
  - `repo/drawings` - compiles draw.io files to png (one per page) (analog to `drawings`)
  - `repo/flash-forward` - updates all dependencies to latest versions (analog to `flash-forward`)
  - `repo/update-scripts` - runs cli to update repo's configs (CI, Doc boilerplate, Linting, Style, etc) via it's template repository (analog to `drawings`)
  - `build:prod` - `build`s code in production mode (minify, uglify, doc extraction, and no source-map for bundled production)
  - `build` - `build`s code in development mode

## Considerations

- Setup for node 20, but will work at least with 16;
- Requires docker to build documentation (drawings and PlantUML)



## Coding Principles

- group similar functionality in folders (analog to namespaces but without any namespace declaration)
- one class per file;
- one interface per file (unless interface is just used as a type);
- group types as other interfaces in a types.ts file per folder;
- group constants or enums in a constants.ts file per folder;
- group decorators in a decorators.ts file per folder;
- group pure/utilitarian functions in a utils.ts file per folder, or create a dedicated file per related functionality. Try to limit the export of these outside the package.
- always import from the specific file, never from a folder or index file (exceptions for dependencies on other packages)
- All classes, interfaces, constants and types should always be exported
