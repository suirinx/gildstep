package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedBucketType
import io.github.suirinx.gildstep.ui.localizedConflictKind
import io.github.suirinx.gildstep.ui.localizedConflictStatus
import io.github.suirinx.gildstep.ui.localizedConflictSummary
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.SyncViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConflictResolutionScreen(
    viewModel: SyncViewModel,
    privacyMasked: Boolean = false,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_conflicts"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.canvas,
                    titleContentColor = colors.inkPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = {
                    Text(stringResource(R.string.sync_conflicts_title, state.openConflicts.size))
                },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.openConflicts.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (isZh) {
                                "所有多端同步记录均已保持一致，暂无需要处理的冲突。"
                            } else {
                                "All synced records are consistent. No conflicts require review."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }

            items(state.openConflicts, key = { it.conflictId }) { conflict ->
                SectionCard(
                    title = localizedConflictKind(conflict.conflictKind, isZh),
                    subtitle = localizedBucketType(conflict.bucketType, isZh),
                    borderColor = colors.statusWarn.copy(alpha = 0.55f),
                    trailing = {
                        StatusPill(
                            text = localizedConflictStatus(conflict.status, isZh),
                            color = colors.statusWarn,
                            backgroundColor = colors.statusWarnSoft,
                        )
                    },
                ) {
                    Text(
                        text = if (isZh) "发现时间：${conflict.detectedAt.take(16).replace('T', ' ')}" else "Detected: ${conflict.detectedAt.take(16).replace('T', ' ')}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = localizedConflictSummary(conflict, isZh, privacyMasked),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = { viewModel.resolveConflictOneClick(conflict.conflictId, "KEEP_LOCAL") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Text(if (isZh) "保留本机" else "Keep Local", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = { viewModel.resolveConflictOneClick(conflict.conflictId, "KEEP_REMOTE") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(if (isZh) "保留远端" else "Keep Remote", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (conflict.conflictKind != "broker_order_mismatch") OutlinedButton(
                            onClick = { viewModel.resolveConflictOneClick(conflict.conflictId, "KEEP_BOTH") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(if (isZh) "两条均留" else "Keep Both", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}
