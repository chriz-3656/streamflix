package com.streamflix.mobile.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import coil.load
import com.streamflix.mobile.R
import com.streamflix.mobile.data.Channel
import com.streamflix.mobile.data.M3uParser
import com.streamflix.mobile.databinding.ItemChannelBinding

class ChannelAdapter(
    private val isFavoriteProvider: (Channel) -> Boolean,
    private val onChannelClick: (Channel) -> Unit,
    private val onFavoriteClick: (Channel) -> Unit
) : ListAdapter<Channel, ChannelAdapter.ChannelViewHolder>(DIFF_CALLBACK) {

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ChannelViewHolder {
        val binding = ItemChannelBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return ChannelViewHolder(binding)
    }

    override fun onBindViewHolder(holder: ChannelViewHolder, position: Int) {
        holder.bind(getItem(position))
    }

    inner class ChannelViewHolder(
        private val binding: ItemChannelBinding
    ) : RecyclerView.ViewHolder(binding.root) {

        fun bind(channel: Channel) {
            binding.channelName.text = channel.name
            binding.channelGroup.text = channel.group
            binding.channelBadge.text = if (channel.resolution != "LIVE") {
                channel.resolution.uppercase()
            } else {
                M3uParser.detectFormat(channel.url)
            }

            val initials = channel.name
                .trim()
                .take(2)
                .uppercase()
                .ifEmpty { "TV" }
            binding.channelInitials.text = initials

            if (channel.logo.isNotEmpty()) {
                binding.channelLogo.visibility = View.VISIBLE
                binding.channelLogo.load(channel.logo) {
                    crossfade(true)
                    listener(
                        onError = { _, _ -> binding.channelLogo.visibility = View.INVISIBLE },
                        onSuccess = { _, _ -> binding.channelLogo.visibility = View.VISIBLE }
                    )
                }
            } else {
                binding.channelLogo.setImageDrawable(null)
                binding.channelLogo.visibility = View.INVISIBLE
            }

            val fav = isFavoriteProvider(channel)
            binding.favToggleButton.setImageResource(
                if (fav) R.drawable.ic_heart_filled else R.drawable.ic_heart_outline
            )
            binding.favToggleButton.setColorFilter(
                ContextCompat.getColor(
                    binding.root.context,
                    if (fav) R.color.accent_brand else R.color.text_secondary
                )
            )

            binding.root.setOnClickListener { onChannelClick(channel) }
            binding.favToggleButton.setOnClickListener {
                onFavoriteClick(channel)
                val pos = bindingAdapterPosition
                if (pos != RecyclerView.NO_POSITION) {
                    notifyItemChanged(pos)
                }
            }
        }
    }

    companion object {
        private val DIFF_CALLBACK = object : DiffUtil.ItemCallback<Channel>() {
            override fun areItemsTheSame(oldItem: Channel, newItem: Channel): Boolean =
                oldItem.url == newItem.url

            override fun areContentsTheSame(oldItem: Channel, newItem: Channel): Boolean =
                oldItem == newItem
        }
    }
}
