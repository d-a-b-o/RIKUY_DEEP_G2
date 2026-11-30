param location string = resourceGroup().location
@minLength(3)
@maxLength(10)
param prefix string
@secure()
param postgresPassword string

var suffix = uniqueString(resourceGroup().id)
var postgresSubnet = '${network.id}/subnets/postgres'
var containerSubnet = '${network.id}/subnets/containers'

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${prefix}-pilot'
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.43.0.0/24'] }
    subnets: [
      {
        name: 'containers'
        properties: {
          addressPrefix: '10.43.0.0/26'
          delegations: [
            {
              name: 'container-apps'
              properties: { serviceName: 'Microsoft.App/environments' }
            }
          ]
        }
      }
      {
        name: 'postgres'
        properties: {
          addressPrefix: '10.43.0.64/28'
          delegations: [
            {
              name: 'flexible-server'
              properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' }
            }
          ]
        }
      }
    ]
  }
}

resource dns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${prefix}-${suffix}.private.postgres.database.azure.com'
  location: 'global'
  resource link 'virtualNetworkLinks' = {
    name: 'pilot'
    location: 'global'
    properties: {
      virtualNetwork: { id: network.id }
      registrationEnabled: false
    }
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: '${prefix}-${suffix}'
  location: location
  tags: { workload: 'rikuy-293-pilot', pilot: prefix }
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: 'rikuyadmin'
    administratorLoginPassword: postgresPassword
    storage: { storageSizeGB: 32, autoGrow: 'Disabled' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: {
      delegatedSubnetResourceId: postgresSubnet
      privateDnsZoneArmResourceId: dns.id
      publicNetworkAccess: 'Disabled'
    }
  }
  dependsOn: [dns::link]
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefix}-pilot'
  location: location
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: containerSubnet
      internal: false
    }
    // Azure CLI transmite null cuando se elige --logs-destination none.
    appLogsConfiguration: {
      destination: null
      logAnalyticsConfiguration: null
    }
    workloadProfiles: [
      { name: 'Consumption', workloadProfileType: 'Consumption' }
    ]
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: '${prefix}acr${suffix}'
  location: location
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

resource pull 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${prefix}-acr-pull'
  location: location
}

resource pullRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, pull.id, 'AcrPull')
  scope: registry
  properties: {
    principalId: pull.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
  }
}

var site = 'https://${prefix}-web.${environment.properties.defaultDomain}'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: '${prefix}${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: true
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      cors: {
        corsRules: [
          {
            allowedOrigins: [site]
            allowedMethods: ['GET', 'HEAD', 'OPTIONS']
            allowedHeaders: ['*']
            exposedHeaders: ['ETag']
            maxAgeInSeconds: 3600
          }
        ]
      }
    }
    resource models 'containers' = {
      name: 'models'
      properties: { publicAccess: 'Blob' }
    }
  }
}

output siteUrl string = site
output environmentId string = environment.id
output registryName string = registry.name
output registryServer string = registry.properties.loginServer
output pullIdentityId string = pull.id
output postgresName string = postgres.name
output postgresHost string = postgres.properties.fullyQualifiedDomainName
output storageName string = storage.name
output manifestUrl string = '${storage.properties.primaryEndpoints.blob}models/manifest.json'
