param location string
param prefix string
param environmentId string
param registryServer string
param pullIdentityId string
param image string
param deployWeb bool
@secure()
param settings object

var identity = {
  type: 'UserAssigned'
  userAssignedIdentities: { '${pullIdentityId}': {} }
}
var registries = [{ server: registryServer, identity: pullIdentityId }]
var secretNames = items(settings)
var secrets = [for (entry, index) in secretNames: {
  name: 'config-${index}'
  value: string(entry.value)
}]
var jobEnv = [for (entry, index) in secretNames: {
  name: entry.key
  secretRef: 'config-${index}'
}]
var resources = { cpu: json('0.5'), memory: '1Gi' }

resource migrations 'Microsoft.App/jobs@2024-03-01' = {
  name: '${prefix}-migrate'
  location: location
  identity: identity
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaRetryLimit: 0
      replicaTimeout: 300
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      secrets: secrets
      registries: registries
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: image
          resources: resources
          env: jobEnv
          command: ['sh', '-ec']
          args: ['npm run db:deploy && npm run db:seed && npx --no-install tsx scripts/register-azure-model.ts']
        }
      ]
    }
  }
}

resource web 'Microsoft.App/containerApps@2024-03-01' = if (deployWeb) {
  name: '${prefix}-web'
  location: location
  identity: identity
  properties: {
    managedEnvironmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      secrets: secrets
      registries: registries
      ingress: { external: true, targetPort: 3000, transport: 'auto', allowInsecure: false }
    }
    template: {
      containers: [{ name: 'web', image: image, resources: resources, env: filter(jobEnv, entry => entry.name != 'SEED_DEMO_PASSWORD') }]
      scale: {
        minReplicas: 0
        maxReplicas: 1
        rules: [{ name: 'http', http: { metadata: { concurrentRequests: '10' } } }]
      }
    }
  }
}
