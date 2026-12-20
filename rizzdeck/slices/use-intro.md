A project with its own logging rules (PGXperts) follows them instead of this skill.

Every program in Simon's projects logs through **cmon-logging**: TypeScript `createLogger` from
`@cmoniq/cmoniq-logging`, Python `create_logger` from `cmon_logging`, bash `source 03_tools/lib/cmon_logging.sh`
and `init_clog "<name>"`. Never `console.log`, `print` or `echo` for a log line, never a logger of your
own. The API reference is the README of `08_devOps_projects/cmon-logging`.
