# dsh-enterprise-identity

English | [中文](README.zh.md)

Corporate identity values shared by trusted Web, WeCom, directory, conversation, and administrator plugins. The internal `employeeId` is an opaque UUID; an OIDC subject or WeCom account is represented only by an `EnterpriseIdentitySubject` binding and never becomes a path, Session id, or authorization role.

`EnterprisePrincipal` is the trusted result of directory resolution. Channel adapters construct an external subject from authenticated transport data, ask the directory to resolve it, and pass the returned principal to corporate services. `EnterpriseEmployeeProfile` carries separate non-authoritative display metadata, including a provider-local root-to-leaf department path; these values never change roles or ownership.

## Model Experience

None, as identity and authorization values stay in the Host control plane and are not inserted into prompts.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The first format uses directory-minted UUIDs for internal entities and symbolic deployment-local ids for providers, channels, and model policies.
- Organization attributes remain Host-only display metadata. Inserting employee context into model requests remains deferred until its Session logging rules are defined.
