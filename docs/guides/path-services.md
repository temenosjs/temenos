# Path: a system of services

You are building several apps that work together: each owns its data, they call each other with typed calls, share events through a broker, and sit behind one gateway. At the end you run the whole system with one command and test it in one process.

**Note:** most systems should start as one app with several modules, and move a module into its own service when there is a reason to. [Start with modules, not services](/guides/microservices-start#start-with-modules-not-services) says when the split pays off, and [Moving a module into its own service](/guides/microservices#moving-a-module-into-its-own-service) shows how.

## 1. Create the system

```bash
bun add -g temenos    # once: installs the tmn command
tmn new system library
cd library
bun install   # tmn comes with the system's packages
tmn gen service gateway --port 3000 --database none --auth jwt --queue none --yes
tmn gen service catalog --database postgres --auth none --queue none --yes
tmn gen service loans --database postgres --auth none --queue none --yes
```

`tmn new system` writes the workspace and a package for the contracts the services share. Each `tmn gen service` writes a whole Temenos JS app with its own database.

## 2. Build it, in this order

1. [Microservices from the start](/guides/microservices-start): the ideas in plain words. Each service owns its data, and there are four ways for services to work together.
2. [A system of services](/guides/example-system): build a five-service library system step by step, with a gateway, events, commands and a saga.
3. [Microservices reference: calling another service](/guides/microservices#calling-another-service): `service<App>()` gives typed calls with service tokens.
4. [Microservices reference: events between services](/guides/microservices#events-between-services): the broker, the outbox and the inbox, so an event is delivered once.
5. [Microservices reference: testing](/guides/microservices#testing): `testSystem` runs every service in one test.
6. [Microservices reference: deploying the system](/guides/microservices#deploying-the-system).

## 3. Copy a finished example

- [A system of services](/guides/example-system): catalog, members, loans and notifications behind a gateway.
- [Split into services](/guides/example-microservices): a smaller start, with two services and one call between them.

## Related

- [What are you building?](/guides/start)
- [Microservices reference](/guides/microservices)
- [Calling other services](/guides/http)
