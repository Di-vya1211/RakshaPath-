# RakshaPath team workflow

Clone the shared fork once and select your branch.

```bash
git clone https://github.com/Di-vya1211/RakshaPath-.git
cd RakshaPath-
git switch feature/ai-ml
```

Use your own branch in the last command.

| Branch | Responsibility |
| --- | --- |
| feature/ai-ml | Divya. Weather, risk scoring, model evaluation and report reliability |
| feature/navigation | Maps, routing, hospitals, citizen and fleet interfaces |
| feature/backend | Identity, persistence, authorization and reporting workflow |
| develop | Integration and testing |
| main | Stable releases |

Before work, run `git fetch origin` and merge `origin/develop` into your feature branch from a clean working tree. Stage specific files and check `git diff --cached` before committing. Run `git push -u origin HEAD` from your feature branch.

Open pull requests against **Di-vya1211/RakshaPath-**, base **develop**. GitHub may suggest the upstream repository by default. Ask another member to review. Merge develop into main by pull request after integration testing. Keep the shared branches in place. These are team conventions until branch protection is enabled.

## Local checks

Use Node 20.19+ and Python 3.11 in a virtual environment. Run from the repository root.

```bash
npm ci
npm ci --prefix frontend
npm run build --prefix frontend
node --test frontend/tests/*.test.mjs tests/business.test.mjs
python -m pip install -r backend/requirements.txt pytest httpx
PYTHONPATH=backend python -m pytest -q tests backend/tests
```

The last command uses Git Bash or a Unix shell. Use synthetic test records and keep secrets, personal data and local datasets out of Git. Document API changes with the consuming team member. See BUSINESS_PILOT.md and ROLE_LOGIN.md for deployment limits.
