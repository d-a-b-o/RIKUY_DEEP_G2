#requires -Version 7.2
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)] [guid] $SubscriptionId,
    [Parameter(Mandatory)] [ValidatePattern('^[a-z][a-z0-9]+$')] [string] $Location,
    [ValidatePattern('^rg-[a-z0-9-]+$')] [string] $ResourceGroup = 'rg-rikuy293-pilot',
    [ValidatePattern('^[a-z][a-z0-9]{2,9}$')] [string] $Prefix = 'rikuy293',
    [uri] $Issuer,
    [string] $Subject
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ([bool] $Issuer -ne [bool] $Subject) {
    throw 'Copia juntos Issuer y Subject identifier desde la conexión de Azure DevOps.'
}
if ($Issuer -and (-not $Issuer.IsAbsoluteUri -or $Issuer.Scheme -ne 'https' -or
        $Issuer.Host -notin @('login.microsoftonline.com', 'vstoken.dev.azure.com') -or
        $Issuer.UserInfo -or $Issuer.Query -or $Issuer.Fragment)) {
    throw 'El emisor debe ser la URL HTTPS de federación que muestra Azure DevOps.'
}

function Invoke-AzureCli {
    $output = & az @args --only-show-errors
    if ($LASTEXITCODE -ne 0) {
        throw "Falló Azure CLI ($($args[0..1] -join ' '), salida $LASTEXITCODE)."
    }
    $output
}

$subscription = Invoke-AzureCli account show --subscription "$SubscriptionId" -o json |
    ConvertFrom-Json
if ($subscription.state -ne 'Enabled') {
    throw "La suscripción $SubscriptionId no está habilitada."
}
Write-Host "Suscripción: $($subscription.name) | Región: $Location | Grupo: $ResourceGroup"

$identityName = "$Prefix-pipelines"
if (-not $PSCmdlet.ShouldProcess($ResourceGroup, "Preparar grupo piloto e identidad $identityName")) {
    return
}

$groupArgs = @('--subscription', "$SubscriptionId", '--resource-group', $ResourceGroup)
$groupExists = Invoke-AzureCli group exists --name $ResourceGroup --subscription "$SubscriptionId" -o tsv
if ($groupExists -eq 'true') {
    $purpose = Invoke-AzureCli group show @groupArgs --query tags.purpose -o tsv
    if ($purpose -ne 'rikuy-293-pilot') {
        throw "El grupo $ResourceGroup ya existe y no está marcado como dedicado a RIKDP-293. Elige otro nombre."
    }
} else {
    Invoke-AzureCli group create @groupArgs --location $Location --tags 'purpose=rikuy-293-pilot' -o none
}

$providers = @(
    'Microsoft.App', 'Microsoft.Network', 'Microsoft.DBforPostgreSQL',
    'Microsoft.ContainerRegistry', 'Microsoft.Storage', 'Microsoft.ManagedIdentity'
)
foreach ($provider in $providers) {
    $state = Invoke-AzureCli provider show --namespace $provider --subscription "$SubscriptionId" --query registrationState -o tsv
    if ($state -ne 'Registered') {
        Write-Host "Registrando $provider..."
        Invoke-AzureCli provider register --namespace $provider --subscription "$SubscriptionId" --wait -o none
    }
}

$identity = Invoke-AzureCli identity create @groupArgs --name $identityName --location $Location -o json |
    ConvertFrom-Json
$scope = $identity.id -replace '/providers/Microsoft.ManagedIdentity/.*$', ''

function Ensure-AzureRole([string] $Role, [string] $Condition = '') {
    $query = "[?principalId=='$($identity.principalId)' && roleDefinitionName=='$Role']"
    $assignments = @(Invoke-AzureCli role assignment list --scope $scope --subscription "$SubscriptionId" --query $query -o json |
        ConvertFrom-Json)
    if ($assignments.Count -gt 0) {
        if ($Condition -and @($assignments | Where-Object { ($_.condition -replace '\s+', ' ').Trim() -ne $Condition }).Count -gt 0) {
            throw "La asignación existente de $Role tiene otra condición. Revisa el acceso en IAM."
        }
        return
    }
    $roleArgs = @('--scope', $scope, '--subscription', "$SubscriptionId",
        '--assignee-object-id', $identity.principalId, '--assignee-principal-type', 'ServicePrincipal',
        '--role', $Role)
    if ($Condition) { $roleArgs += @('--condition', $Condition, '--condition-version', '2.0') }
    Invoke-AzureCli role assignment create @roleArgs -o none
}

Ensure-AzureRole 'Contributor'
Ensure-AzureRole 'AcrPush'
Ensure-AzureRole 'Storage Blob Data Contributor'
$acrPullOnly = @'
(
  (!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'}))
  OR (
    @Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {7f951dda-4ed3-4680-a7ca-43fe172d538d}
    AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] StringEqualsIgnoreCase 'ServicePrincipal'
  )
)
AND
(
  (!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'}))
  OR (
    @Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {7f951dda-4ed3-4680-a7ca-43fe172d538d}
    AND @Resource[Microsoft.Authorization/roleAssignments:PrincipalType] StringEqualsIgnoreCase 'ServicePrincipal'
  )
)
'@
Ensure-AzureRole 'Role Based Access Control Administrator' (($acrPullOnly -replace '\s+', ' ').Trim())

if ($Issuer) {
    $credentials = @(Invoke-AzureCli identity federated-credential list @groupArgs --identity-name $identityName -o json |
        ConvertFrom-Json)
    $existing = @($credentials | Where-Object name -eq 'rikuy-azure-pilot')
    if ($existing.Count) {
        if ($existing[0].issuer -cne $Issuer.OriginalString -or $existing[0].subject -cne $Subject -or
                'api://AzureADTokenExchange' -cnotin $existing[0].audiences) {
            throw 'La credencial rikuy-azure-pilot ya tiene otros datos. Revisa esa conexión antes de cambiarla.'
        }
    } else {
        $federationArgs = @('--identity-name', $identityName, '--name', 'rikuy-azure-pilot',
            '--issuer', $Issuer.OriginalString, '--subject', $Subject, '--audiences', 'api://AzureADTokenExchange')
        Invoke-AzureCli identity federated-credential create @groupArgs @federationArgs -o none
    }
    Write-Host 'Federación configurada. Vuelve a Azure DevOps para verificar y guardar la conexión.'
}

[ordered]@{
    AZURE_SUBSCRIPTION_ID = "$SubscriptionId"
    AZURE_RESOURCE_GROUP  = $ResourceGroup
    AZURE_LOCATION        = $Location
    AZURE_PREFIX          = $Prefix
    AZURE_CLIENT_ID       = $identity.clientId
    AZURE_TENANT_ID       = $identity.tenantId
} | ConvertTo-Json
