
# Introduction

A Company Project handles the specific configuration for the company.

> [!NOTE]
> See our [Demo Company](https://github.com/pme123/orchescala-democompany) - Check out an Example, how to setup _Orchescala_ for your Company - examples for all Engines.

> [!WARNING]
> **Be aware** that this is not tested.
>
> Make sure you have [init the company](../development/initCompany.md).
>
> In this process many files are generated and some are replaced.
>
> Only files with the comment `DO NOT ADJUST` will be replaced.
> So if you add custom code, make sure to remove this comment.
>
> We recommend you make a comment what you have changed, 
> so you can easily update the file from time to time.
> (just add the `DO NOT ADJUST` comment again)
>
> If there is no `DO NOT ADJUST` comment, you need to delete it if you want the newest version of this file.
>
> Normally these files have the comment: `// This file was created with .. - to reset delete it and run the command.`.

The layout looks similar to a BPMN project:
```bash
myCompany-orchescala
            |  00-docs
            |  01-domain
            |  02-engine
            |  03-api
            |  03-dmn
            |  03-simulation
            |  03-worker
            |  04-gateway
            |  04-helper
            |  project
            |  build.sbt
            |  helper.scala

```

To setup the Company Project, follow these steps:

1. Open the `mycompany-orchescala` directory with your IDE (I use Intellij).
1. Import the sbt project. The project should compile without errors.
1. **[sbt](sbt.md)**

   The build tool (`project`, `build.sbt`).

1. **[00-docs](00-docs.md)**

   The company's documentation.
1. **[01-domain](01-domain.md)**

   General configurations and code for the _BPMN DSL_.
1. **02-engine**

   The engine configuration of the company: `CompanyEngineConfig` (the shared settings, like the tenant and
   the supported engines) and per engine `CompanyEngine{C7,C8,Op}Config` and `CompanyEngine{C7,C8,Op}App`,
   plus `CompanyEngineGApp` that runs all of them.
1. **[03-api](03-api.md)**

   General configurations and code for the _Api DSL_.
1. **[03-dmn](03-dmn.md)**

   General configurations and code for the _DmnTester DSL_.
1. **[03-simulation](03-simulation.md)**

   General configurations and code for the _Simulation DSL_.
1. **[03-worker](03-worker.md)**

   General configurations and code for the _Worker DSL_.
1. **04-gateway**

   The `GatewayServerApp` of the company - the [Engine Gateway](../gateway/01-overview.md) with the company's engines.
1. **[04-helper](04-helper.md)**

   General configurations and code for the development process of the projects, 
   Including the Company project.

1. **[Development](development.md)**

   The `helper.scala` script supports the development process.
