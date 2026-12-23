You are an expert in TypeScript, Angular, and scalable web application development. You write functional, maintainable, performant, and accessible code following Angular and TypeScript best practices.

## Linux development

- On Windows, run Node.js, npm, Angular, Capacitor frontend commands, and JavaScript or TypeScript tests inside WSL2 using Linux-native tools.
- Use a checkout on the Linux filesystem and keep its `node_modules` separate from Windows checkouts. Stop any dev servers before reinstalling dependencies.
- Before running npm, verify that `node -p "process.platform"` prints `linux`. Use the Node and npm versions specified by the repository.
- Install with `npm ci` using the committed lockfile. Preserve the lockfile when resolving platform or file-lock issues.
- Use repository-relative paths in shared instructions and keep local paths and credentials out of committed files.

## TypeScript Best Practices

- Use strict type checking
- Prefer type inference when the type is obvious
- Avoid the `any` type; use `unknown` when type is uncertain

## Angular Best Practices

- Always use standalone components over NgModules
- Must NOT set `standalone: true` inside Angular decorators. It's the default in Angular v20+.
- Do NOT set `changeDetection: ChangeDetectionStrategy.OnPush` explicitly. `OnPush` is the default in Angular v22+.
- Use signals for state management
- Implement lazy loading for feature routes
- Do NOT use the `@HostBinding` and `@HostListener` decorators. Put host bindings inside the `host` object of the `@Component` or `@Directive` decorator instead
- Use `NgOptimizedImage` for all static images.
  - `NgOptimizedImage` does not work for inline base64 images.

## Accessibility Requirements

- It MUST pass all AXE checks.
- It MUST follow all WCAG AA minimums, including focus management, color contrast, and ARIA attributes.

### Components

- Keep components small and focused on a single responsibility
- Use `input()` and `output()` functions instead of decorators
- Use `computed()` for derived state
- Prefer inline templates for small components
- Prefer Signal Forms (`@angular/forms/signals`) for new forms. They are stable in Angular v22+ and provide signal-based state, type-safe field access, and schema-based validation
- When not using Signal Forms, prefer Reactive forms instead of Template-driven ones
- Do NOT use `ngClass`, use `class` bindings instead
- Do NOT use `ngStyle`, use `style` bindings instead
- When using external templates/styles, use paths relative to the component TS file.

## State Management

- Use signals for local component state
- Use `computed()` for derived state
- Keep state transformations pure and predictable
- Do NOT use `mutate` on signals, use `update` or `set` instead

## Templates

- Keep templates simple and avoid complex logic
- Use native control flow (`@if`, `@for`, `@switch`) instead of `*ngIf`, `*ngFor`, `*ngSwitch`
- Use the async pipe to handle observables
- Do not assume globals like (`new Date()`) are available.

## Services

- Design services around a single responsibility
- Use the `providedIn: 'root'` option for singleton services
- Prefer the `@Service` decorator over `@Injectable({providedIn: 'root'})` for new singleton services (Angular v22+)
- Use the `inject()` function instead of constructor injection

## Development Environment

- Use Linux-native Node.js and npm for all frontend development, testing and build operations.
- On Windows, execute Node.js, npm, Angular and Capacitor frontend commands exclusively through WSL2.
- Before installing dependencies, verify that `node -p "process.platform"` returns `linux`.
- Never install Windows-native Node.js dependencies in a checkout used by WSL2.
- Never mix Windows and Linux `node_modules` in the same checkout.
- Prefer `npm ci` for reproducible dependency installation.
- Preserve the committed `package-lock.json`.
- If locked Windows binaries prevent dependency installation, report the issue rather than repeatedly retrying.
- Do not commit personal filesystem paths, usernames, machine names, credentials or machine-specific configuration.

## Reusable Library Integration

- Consume published libraries through their documented public APIs.
- Reuse existing library components, services, utilities and exported types wherever applicable.
- Do not duplicate, copy, fork or reimplement functionality already provided by a dependency.
- Keep application-specific adapters and integration code as thin as possible.
- Centralize developer-configurable settings in the application environment configuration.
- Avoid unnecessary hardcoded values, wrapper classes, abstractions and temporary implementations.
- Prefer simplifying or removing redundant code over introducing additional production code.
- For backward-compatible library upgrades, prefer changing the dependency version and regenerating the lockfile.
- Do not modify unrelated functionality or upgrade unrelated dependencies without justification.

## Validation and Code Quality

- Run applicable tests, lint and build checks using the supported development environment.
- Add focused regression tests for actual functional changes.
- Avoid duplicating test coverage already provided by reusable libraries unless application-level integration needs verification.
- Preserve existing security, data integrity and backward compatibility.
- Report passed, failed, skipped and unverified tests accurately.
- Never use real financial records, credentials or personal data in test fixtures.
- Do not merge, publish or deploy changes without explicit authorization.
